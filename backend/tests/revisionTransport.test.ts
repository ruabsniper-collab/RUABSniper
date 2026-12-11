import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, stat, unlink, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "dotenv";
import type { Client } from "pg";
import { RevisionTransport, type RevisionConnection } from "../lib/revisionTransport.js";
import { databaseRevisionConfig, openDatabaseRevision, REVISION_SQL, SESSION_SQL } from "../lib/databaseRevision.js";
import { updatePrivateDatabaseEnv, savePrivateDatabaseEnv } from "../lib/privateDatabaseEnv.js";
import { WatchRevision } from "../lib/watchRevision.js";
import { WatchMirror } from "../lib/watchMirror.js";
import { checkRevisionSpeed } from "../lib/revisionSpeedCheck.js";

const A = "a".repeat(32), B = "b".repeat(32);
const env = { SUPABASE_URL: "https://skibbcgdkvcaxgnedvxw.supabase.co", WATCH_DATABASE_HOST: "aws-0-us-west-2.pooler.supabase.com",
  WATCH_DATABASE_USER: "postgres.skibbcgdkvcaxgnedvxw", WATCH_DATABASE_PASSWORD_B64: Buffer.from("test-only-secret").toString("base64") };

test("unconfigured installations keep the existing fresh API checks", async () => {
  let reads = 0;
  const transport = new RevisionTransport(async () => { reads++; return reads === 1 ? A : B; });
  assert.equal(await transport.read(), A); assert.equal(await transport.read(), B);
  assert.equal(transport.stats().configured, false); assert.equal(reads, 2);
  await transport.close();
});

test("12,000 unchanged fast cycles use one database connection and no revision API requests; silent changes still refresh next check", async () => {
  let opens = 0, reads = 0, api = 0, closed = 0, snapshotReads = 0, fingerprint = A;
  let rows = [{ id: "old" }];
  const transport = new RevisionTransport(async () => { api++; return fingerprint; }, async () => {
    opens++; return { read: async () => { reads++; return fingerprint; }, close: async () => { closed++; } };
  });
  const mirror = new WatchMirror(async () => { snapshotReads++; return rows; }); mirror.setConnected(true);
  const guard = new WatchRevision(() => transport.read(), async () => { mirror.invalidate(); await mirror.read(); });
  for (let i = 0; i < 12_000; i++) await guard.check();
  assert.equal(reads, 12_000); assert.equal(opens, 1); assert.equal(api, 0); assert.equal(snapshotReads, 1);
  rows = [{ id: "new" }]; fingerprint = B;
  await guard.check(); assert.deepEqual(await mirror.read(), rows); assert.equal(snapshotReads, 2);
  await transport.close(); assert.equal(closed, 1);
});

test("concurrent consumers share one in-flight check rather than opening connections or accumulating queued queries", async () => {
  let opens = 0, reads = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const transport = new RevisionTransport(async () => B, async () => {
    opens++; return { read: async () => { reads++; await gate; return A; }, close: async () => {} };
  });
  const callers = Array.from({ length: 20 }, () => transport.read());
  release(); assert.ok((await Promise.all(callers)).every(value => value === A));
  assert.equal(opens, 1); assert.equal(reads, 1);
  await transport.read(); assert.equal(reads, 2); await transport.close();
});

test("connection failure falls back in the same check, rate-limits reconnection, and redacts errors", async () => {
  let now = 0, attempts = 0, api = 0, warnings = 0;
  const transport = new RevisionTransport(async () => { api++; return B; }, async () => {
    attempts++; throw Error("password=VERY-PRIVATE-DATABASE-PASSWORD");
  }, () => now, () => { warnings++; });
  assert.equal(await transport.read(), B);
  for (let i = 0; i < 100; i++) await transport.read();
  assert.equal(attempts, 1); assert.equal(api, 101); assert.equal(warnings, 1);
  now = 30_000; await transport.read(); assert.equal(attempts, 2);
  assert.doesNotMatch(JSON.stringify(transport.stats()), /PRIVATE|password|endpoint/);
  await transport.close();
});

test("dropped connections and invalid database responses use fresh API results then recover", async () => {
  for (const bad of ["disconnect", "invalid"] as const) {
    let now = 0, opens = 0, closes = 0, broken = false;
    const transport = new RevisionTransport(async () => B, async () => {
      opens++; return { read: async () => { if (broken && opens === 1) {
        if (bad === "disconnect") throw Error("socket closed"); return "bad response";
      } return A; }, close: async () => { closes++; } };
    }, () => now, () => {});
    assert.equal(await transport.read(), A); broken = true;
    assert.equal(await transport.read(), B); assert.equal(closes, 1);
    assert.equal(transport.stats().transport, "api");
    now = 30_000; assert.equal(await transport.read(), A); assert.equal(opens, 2);
    await transport.close(); assert.equal(closes, 2);
  }
});

test("failure of both paths rejects instead of returning a previous fingerprint", async () => {
  let fail = false;
  const transport = new RevisionTransport(async () => { throw Error("API unavailable"); }, async () => ({
    read: async () => { if (fail) throw Error("database unavailable"); return A; }, close: async () => {},
  }), Date.now, () => {});
  assert.equal(await transport.read(), A); fail = true;
  await assert.rejects(transport.read(), /API unavailable/);
  await assert.rejects(transport.read(), /API unavailable/);
  await transport.close();
});

test("shutdown during connection establishment closes the eventual connection without starting fallback work", async () => {
  let release!: (value: RevisionConnection) => void, closed = 0, api = 0;
  const transport = new RevisionTransport(async () => { api++; return B; }, () => new Promise(resolve => { release = resolve; }));
  const pending = transport.read(), rejected = assert.rejects(pending, /closed/);
  const closing = transport.close();
  release({ read: async () => A, close: async () => { closed++; } });
  await rejected; await closing;
  assert.equal(closed, 1); assert.equal(api, 0);
  await assert.rejects(transport.read(), /closed/);
});

test("shutdown during an API fallback does not certify its late result", async () => {
  let release!: (revision: string) => void;
  const transport = new RevisionTransport(() => new Promise(resolve => { release = resolve; }));
  const pending = transport.read(), rejected = assert.rejects(pending, /closed/);
  const closing = transport.close(); release(A);
  await rejected; await closing; assert.equal(transport.stats().apiReads, 0);
});

test("database settings pin the project, fixed port, TLS verification, deadlines and explicit fields", () => {
  assert.equal(databaseRevisionConfig({}), undefined);
  const config = databaseRevisionConfig(env)!;
  assert.equal(typeof config.ssl, "object");
  assert.equal((config.ssl as { rejectUnauthorized: boolean }).rejectUnauthorized, true);
  assert.match((config.ssl as { ca: string }).ca, /BEGIN CERTIFICATE/); assert.equal(config.port, 5432);
  assert.equal(config.connectionTimeoutMillis, 2_000); assert.equal(config.query_timeout, 2_000);
  assert.equal(config.connectionString, undefined); assert.equal(config.password, "test-only-secret");
  for (const invalid of [{ WATCH_DATABASE_HOST: "attacker.example" }, { WATCH_DATABASE_USER: "postgres.otherproject" },
    { WATCH_DATABASE_PASSWORD_B64: "not base64!" }, { SUPABASE_URL: "https://attacker.example" }]) {
    assert.throws(() => databaseRevisionConfig({ ...env, ...invalid }), /Invalid private database settings/);
  }
});

test("the driver initializes a read-only session once, reuses it, and handles idle connection errors", async () => {
  const client = new EventEmitter() as EventEmitter & { connect(): Promise<void>; query(sql: string): Promise<unknown>; end(): Promise<void> };
  const queries: string[] = []; let connections = 0, endings = 0;
  client.connect = async () => { connections++; };
  client.query = async sql => { queries.push(sql); return { rows: [{ revision: A }] }; };
  client.end = async () => { endings++; };
  const connection = await openDatabaseRevision(databaseRevisionConfig(env)!, () => client as unknown as Client);
  assert.equal(await connection.read(), A); assert.equal(await connection.read(), A);
  assert.deepEqual(queries, [SESSION_SQL, REVISION_SQL, REVISION_SQL]); assert.match(SESSION_SQL, /default_transaction_read_only = on/);
  assert.equal(connections, 1);
  client.emit("error", Error("socket failure")); await assert.rejects(connection.read(), /unavailable/);
  await connection.close(); await connection.close(); assert.equal(endings, 1);
});

test("private env updates preserve unrelated configuration and handle special password characters without plaintext", () => {
  const password = 'special # $ " \\ \' password';
  const settings = { ...env, WATCH_DATABASE_PASSWORD_B64: Buffer.from(password).toString("base64") };
  const source = '# keep this\nOTHER_SECRET="untouched"\nexport WATCH_DATABASE_HOST=old\nWATCH_DATABASE_HOST=duplicate\n';
  const result = updatePrivateDatabaseEnv(source, settings), parsed = parse(result);
  assert.equal(parsed.OTHER_SECRET, "untouched"); assert.match(result, /^# keep this/);
  assert.equal(result.match(/^WATCH_DATABASE_HOST=/gm)?.length, 1);
  assert.equal(Buffer.from(parsed.WATCH_DATABASE_PASSWORD_B64, "base64").toString(), password);
  assert.ok(!result.includes(password));
});

test("private settings save atomically into an owner-only file without leftover credential copies", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ruab-private-env-")), path = join(directory, ".env");
  try {
    await writeFile(path, "OTHER_SECRET=keep\n");
    await savePrivateDatabaseEnv(path, env);
    assert.equal(parse(await readFile(path, "utf8")).OTHER_SECRET, "keep");
    assert.deepEqual(await readdir(directory), [".env"]);
    if (process.platform !== "win32") assert.equal((await stat(path)).mode & 0o777, 0o600);
  } finally { await unlink(path); await rmdir(directory); }
});

test("the activation gate rejects a slower database path and compares warm, alternating checks", async () => {
  for (const databaseMs of [60, 150, 250]) {
    let now = 0, databaseReads = 0, apiReads = 0;
    const order: string[] = [];
    const result = await checkRevisionSpeed(async () => {
      order.push("database"); now += databaseReads++ === 0 ? 900 : databaseMs; return A;
    }, async () => { order.push("api"); now += apiReads++ === 0 ? 500 : 150; return A; }, () => now);
    assert.equal(result.databaseMs, databaseMs); assert.equal(result.apiMs, 150);
    assert.equal(result.activate, databaseMs <= 150);
    assert.equal(databaseReads, 6); assert.equal(apiReads, 6);
    assert.deepEqual(order.slice(2, 6), ["database", "api", "api", "database"]);
  }
  await assert.rejects(checkRevisionSpeed(async () => "invalid", async () => A), /Invalid watch revision/);
});
