import { Pool, type PoolClient, type PoolConfig } from "pg";
import type { PushSubscriptionLookup } from "../../web/server/subscriptionLookup.js";
import type { WatchRow } from "./pollOnce.js";

export type DirectClaimResult = {
  claimed: boolean;
  subscription?: PushSubscriptionLookup;
  reused: boolean;
};

export type DirectClaim = {
  warm(): Promise<void>;
  claim(watch: WatchRow, claimedAt: string): Promise<DirectClaimResult>;
  stats(): { claims: number; reused: number; failures: number };
  close(): Promise<void>;
};

// Atomically claim the opening generation and fetch the fresh push subscription
// in a single Postgres round-trip over a warm TLS connection.
export const CLAIM_OPEN_SQL = `
with claimed as (
  update public.watches
  set last_status = true, notified_at = $1::timestamptz
  where id = $2::uuid
    and device_id = $3
    and last_status = $4
    and (
      ($5::timestamptz is null and notified_at is null)
      or notified_at = $5::timestamptz
    )
  returning id, device_id
)
select c.id, p.endpoint, p.p256dh, p.auth, p.app_origin
from claimed c
left join public.push_subscriptions p on p.device_id = c.device_id
`;

type ClaimRow = {
  id: string;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  app_origin: string | null;
};

type PoolLike = {
  connect(): Promise<PoolClientLike>;
  on(event: "error", listener: () => void): unknown;
  end(): Promise<void>;
};

type PoolClientLike = {
  query<R = ClaimRow>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
  release(destroy?: boolean | Error): void;
};

export function createDirectClaim(
  config: PoolConfig,
  makePool: (settings: PoolConfig) => PoolLike = settings => new Pool(settings) as unknown as PoolLike,
): DirectClaim {
  const pool = makePool({
    ...config,
    application_name: "ruab-alert-claim",
    max: 4,
    // Keep idle TLS connections open so openings don't pay cold handshakes.
    idleTimeoutMillis: 0,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 2_000,
    query_timeout: 2_000,
  });
  // Idle socket resets emit on the pool; never let one crash the worker.
  pool.on("error", () => {});

  const seenClients = new WeakSet<PoolClientLike>();
  let claims = 0;
  let reusedCount = 0;
  let failures = 0;
  let closed = false;

  const warm = async () => {
    if (closed) return;
    let client: PoolClientLike | undefined;
    try {
      client = await pool.connect();
      await client.query("select 1");
      seenClients.add(client);
      client.release();
    } catch {
      client?.release(true);
    }
  };

  const claim = async (watch: WatchRow, claimedAt: string): Promise<DirectClaimResult> => {
    if (closed) throw new Error("Direct claim pool closed");
    claims++;
    let client: PoolClientLike | undefined;
    let queryError: unknown;
    try {
      client = await pool.connect();
      const reused = seenClients.has(client);
      if (reused) reusedCount++;
      seenClients.add(client);
      const result = await client.query<ClaimRow>(CLAIM_OPEN_SQL, [
        claimedAt,
        watch.id,
        watch.device_id,
        watch.last_status,
        watch.notified_at,
      ]);
      client.release();
      client = undefined;
      const row = result.rows[0];
      if (!row) return { claimed: false, reused };
      const data = row.endpoint && row.p256dh && row.auth
        ? { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth, app_origin: row.app_origin ?? null }
        : null;
      return { claimed: true, subscription: { data, error: null }, reused };
    } catch (error) {
      failures++;
      queryError = error;
      if (client) {
        client.release(true);
        client = undefined;
      }
      throw queryError;
    }
  };

  const close = async () => {
    if (closed) return;
    closed = true;
    await pool.end().catch(() => {});
  };

  return {
    warm,
    claim,
    stats: () => ({ claims, reused: reusedCount, failures }),
    close,
  };
}
