import test from "node:test";
import assert from "node:assert/strict";
import { CLAIM_OPEN_SQL, createDirectClaim } from "../lib/directClaim.js";
import type { WatchRow } from "../lib/pollOnce.js";

const watch: WatchRow = {
  id: "11111111-1111-4111-8111-111111111111",
  device_id: "device-1",
  term_year: 2027,
  term_code: 1,
  index_number: "15794",
  last_status: false,
  notified_at: null,
};

function makeFakePool(handler: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>) {
  let released = 0;
  let destroyed = 0;
  let ended = 0;
  let createdSettings: Record<string, unknown> | undefined;
  const client = {
    query: async <R>(sql: string, params?: unknown[]) => (await handler(sql, params)) as { rows: R[] },
    release: (destroy?: boolean | Error) => { if (destroy) destroyed++; else released++; },
  };
  return {
    get released() { return released; },
    get destroyed() { return destroyed; },
    get ended() { return ended; },
    get settings() { return createdSettings; },
    makePool: (settings: Record<string, unknown>) => {
      createdSettings = settings;
      return {
        connect: async () => client,
        on: () => {},
        end: async () => { ended++; },
      };
    },
  };
}

test("direct claim keeps pool warm and returns fresh subscription in one query", async () => {
  const seen: { sql: string; params?: unknown[] }[] = [];
  const fake = makeFakePool(async (sql, params) => {
    seen.push({ sql, params });
    if (sql === "select 1") return { rows: [] };
    return {
      rows: [{
        id: watch.id,
        endpoint: "https://web.push.apple.com/abc",
        p256dh: "p256dh-key",
        auth: "auth-key",
        app_origin: "https://ruabsniper.vercel.app",
      }],
    };
  });
  const claim = createDirectClaim({ host: "db.example.supabase.co" }, fake.makePool);
  assert.equal(fake.settings?.idleTimeoutMillis, 0);
  assert.equal(fake.settings?.max, 4);
  assert.equal(fake.settings?.application_name, "ruab-alert-claim");

  await claim.warm();
  const first = await claim.claim(watch, "2026-12-24T05:00:00.000Z");
  assert.equal(first.claimed, true);
  assert.equal(first.reused, true);
  assert.deepEqual(first.subscription, {
    data: {
      endpoint: "https://web.push.apple.com/abc",
      p256dh: "p256dh-key",
      auth: "auth-key",
      app_origin: "https://ruabsniper.vercel.app",
    },
    error: null,
  });
  assert.equal(seen.filter(q => q.sql === "select 1").length, 4);
  const claimQuery = seen.at(-1)!;
  assert.equal(claimQuery.sql, CLAIM_OPEN_SQL);
  assert.deepEqual(claimQuery.params, [
    "2026-12-24T05:00:00.000Z",
    watch.id,
    watch.device_id,
    false,
    null,
  ]);
  assert.deepEqual(claim.stats(), { claims: 1, reused: 1, failures: 0 });
  await claim.close();
  assert.equal(fake.ended, 1);
});

test("warm holds all four slots concurrently so distinct pool connections are opened", async () => {
  let active = 0;
  let peak = 0;
  let created = 0;
  const idle: { query: (sql: string) => Promise<{ rows: unknown[] }>; release: (destroy?: boolean | Error) => void }[] = [];
  const makePool = () => ({
    connect: async () => {
      const client = idle.pop() ?? (() => {
        created++;
        const c = {
          query: async (sql: string) => {
            if (sql === "select 1") {
              active++;
              peak = Math.max(peak, active);
              await new Promise(resolve => setTimeout(resolve, 10));
              active--;
              return { rows: [] };
            }
            return { rows: [{ id: watch.id, endpoint: null, p256dh: null, auth: null, app_origin: null }] };
          },
          release: (destroy?: boolean | Error) => { if (!destroy) idle.push(c); },
        };
        return c;
      })();
      return client;
    },
    on: () => {},
    end: async () => {},
  });

  const claim = createDirectClaim({}, makePool);
  await claim.warm();
  assert.equal(created, 4);
  assert.equal(peak, 4);

  // Three concurrent burst claims all hit already-warm connections.
  const results = await Promise.all([
    claim.claim(watch, "2026-12-28T23:12:00.000Z"),
    claim.claim(watch, "2026-12-28T23:12:00.000Z"),
    claim.claim(watch, "2026-12-28T23:12:00.000Z"),
  ]);
  assert.ok(results.every(r => r.claimed && r.reused));
  assert.equal(created, 4);
  assert.deepEqual(claim.stats(), { claims: 3, reused: 3, failures: 0 });
  await claim.close();
});

test("direct claim handles missing subscription and lost race cleanly", async () => {
  let mode: "no-sub" | "lost" = "no-sub";
  const fake = makeFakePool(async () => (mode === "lost"
    ? { rows: [] }
    : { rows: [{ id: watch.id, endpoint: null, p256dh: null, auth: null, app_origin: null }] }));
  const claim = createDirectClaim({}, fake.makePool);

  const noSub = await claim.claim(watch, "2026-12-24T05:00:00.000Z");
  assert.equal(noSub.claimed, true);
  assert.equal(noSub.reused, false);
  assert.deepEqual(noSub.subscription, { data: null, error: null });

  mode = "lost";
  const lost = await claim.claim(watch, "2026-12-24T05:00:01.000Z");
  assert.equal(lost.claimed, false);
  assert.equal(lost.reused, true);
  assert.equal(lost.subscription, undefined);
  await claim.close();
});

test("direct claim destroys client on query error and rejects after close", async () => {
  const fake = makeFakePool(async () => { throw new Error("socket reset"); });
  const claim = createDirectClaim({}, fake.makePool);

  await assert.rejects(() => claim.claim(watch, "2026-12-24T05:00:00.000Z"), /socket reset/);
  assert.equal(fake.destroyed, 1);
  assert.deepEqual(claim.stats(), { claims: 1, reused: 0, failures: 1 });

  await claim.close();
  await assert.rejects(() => claim.claim(watch, "2026-12-24T05:00:01.000Z"), /closed/);
});
