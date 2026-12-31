// The persistent sniper loop — polls the SOC "open sections" endpoint every
// ~0.25-0.35 seconds between cycle starts when requests fit, instead of relying on an external per-minute
// cron trigger.
//
// Why this exists at all: every free scheduled-trigger service (GitHub
// Actions, cron-job.org, Cloudflare Cron Triggers) bottoms out at a 1-minute
// floor — verified, not assumed, back when this project first set up
// cron-job.org. There is no config change that gets a *triggered* job below
// that floor. Getting real single-digit-second notification latency needs a
// long-running process that loops on its own timer instead of waiting to be
// triggered — which in turn needs somewhere that stays on between loop
// iterations, unlike Vercel/GitHub Actions' one-shot functions. Hence: this
// script, meant to run under systemd (see README) on a free-tier always-on
// VM, not as a serverless function.
//
// Each semester now owns its own request deadline. A stalled feed cannot hold
// the next healthy semester check. Watch synchronization stays shared, rather
// than multiplying database revision reads by the number of semesters.
//
// This does NOT replace web/api/poll.ts + the cron-job.org 1-minute ping —
// that path keeps running as a slower fallback. If this worker's VM is ever
// down (reboot, host maintenance, connectivity blip), the 1-minute path
// can still detect openings that remain visible at its next check. Both
// write to the same `watches.last_status` column and both run against it
// concurrently, by design — that's genuinely safe now, but it wasn't just
// from "whichever one runs first wins" as this comment used to claim: a
// plain read-then-send-then-write let both of them read last_status=false
// in the same window and both send a push before either write landed,
// confirmed live as the actual cause of duplicate "seat opened"
// notifications. pollOnce.ts's UPDATE ... WHERE last_status = false is
// the real guard — an atomic claim, not a hope. Don't remove it.
//
// Politeness/self-preservation: jittered interval (not a robotic exact
// period) plus exponential backoff on repeated failures, so a rough patch
// on Rutgers' end (or, worse, an IP-level rate limit triggered by this very
// script) doesn't turn into a tight retry loop hammering it further.

import "dotenv/config";
import { pollOnce, createWorkerLabelCache } from "../lib/pollOnce.js";
import { termKey, termLabel } from "../lib/term.js";
import { heartbeatUrl, startMonitor, WorkerHealth } from "../lib/workerHealth.js";
import { SeatObservations } from "../lib/seatObservations.js";
import { closeSupabaseTransport, enableSupabaseKeepAlive, supabaseAdmin } from "../lib/supabaseAdmin.js";
import type { Term } from "../lib/term.js";
import { POLL_INTERVAL_MS, POLL_JITTER_MS, pollDelay } from "../lib/pollTiming.js";
import { DeliveryPool } from "../lib/deliveryPool.js";
import type { WatchRow } from "../lib/pollOnce.js";
import { createWorkerWatches } from "../lib/workerWatches.js";
import { SemesterPoller } from "../lib/semesterPoller.js";
import { fetchOpenIndexes, OpenFeedDecoder } from "../lib/soc.js";
import { closePushTransport, preconnectPush, preconnectPushBatch, syncPushOrigins, WARM_REFRESH_INTERVAL_MS, warmPushConnections, warmPushPreparation } from "../lib/webPush.js";
import { databaseRevisionConfig } from "../lib/databaseRevision.js";
import { createDirectClaim, type DirectClaim } from "../lib/directClaim.js";
import { createOptimisticPush } from "../lib/optimisticPush.js";
import { createLoopHealth } from "../lib/loopHealth.js";

const HEARTBEAT_EVERY = 60;

let stopping = false;
let stopFeeds: (() => void) | undefined;
process.on("SIGINT", () => { stopping = true; stopFeeds?.(); });
process.on("SIGTERM", () => { stopping = true; stopFeeds?.(); });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  console.log(`[poll-worker] starting, base interval ${POLL_INTERVAL_MS}ms + up to ${POLL_JITTER_MS}ms jitter`);
  enableSupabaseKeepAlive();
  console.log("[poll-worker] Supabase REST keep-alive enabled (30s idle retention)");
  let directClaim: DirectClaim | undefined;
  let claimKeepAlive: NodeJS.Timeout | undefined;
  try {
    const dbConfig = databaseRevisionConfig(process.env);
    if (dbConfig) {
      directClaim = createDirectClaim(dbConfig);
      void directClaim.warm();
      claimKeepAlive = setInterval(() => {
        void directClaim?.warm();
      }, 5 * 60_000);
      claimKeepAlive.unref();
      console.log("[poll-worker] direct Postgres claim pool enabled (4 warm connections, 5m keep-alive)");
    }
  } catch {
    console.warn("[poll-worker] direct claim pool unavailable; using REST claims");
  }

  let consecutiveFailures = 0;
  let iteration = 0;
  let watchHints: WatchRow[] = [];
  let labelKeys: { year: number; code: number; index: string }[] = [];
  const watchPositions = new Map<string, number>();
  let cycleTotalMs = 0;
  let longestCycleMs = 0;
  const labelCache = createWorkerLabelCache();
  const deliveryPool = new DeliveryPool();
  const watchSync = createWorkerWatches();
  const health = new WorkerHealth();
  const loopHealth = createLoopHealth();
  const optimisticPush = process.env.POLL_STANDBY === "true" ? createOptimisticPush() : undefined;
  const ping = heartbeatUrl(process.env.WORKER_HEARTBEAT_URL);
  if (process.env.WORKER_HEARTBEAT_URL && !ping) console.warn("[health] invalid monitor URL, monitoring disabled");
  const stopMonitor = ping ? startMonitor(health, ping) : undefined;
  const refreshStandby = async () => {
    if (!health.ready(Date.now())) return;
    try {
      const { data, error } = await supabaseAdmin.rpc("poll_primary_ready", { renew: true })
        .abortSignal(AbortSignal.timeout(5000));
      if (error || data !== true) throw new Error();
      optimisticPush?.setHeartbeatOk();
    } catch {
      optimisticPush?.clearHeartbeat();
      console.warn("[health] backup may be polling: heartbeat failed");
      return;
    }
    if (optimisticPush) {
      try {
        const { data, error } = await supabaseAdmin.from("push_subscriptions")
          .select("device_id,endpoint,p256dh,auth,app_origin")
          .abortSignal(AbortSignal.timeout(5000));
        if (!error && Array.isArray(data)) {
          optimisticPush.setSubscriptions(data);
          syncPushOrigins(data);
          warmPushConnections();
        }
      } catch { /* Keep previous valid entries until TTL expires. */ }
    }
  };
  warmPushConnections();
  setImmediate(() => {
    if (!stopping && !warmPushPreparation()) console.warn("[poll-worker] push preparation warmup unavailable");
  });
  // Keep push TLS sockets replenished independently of heartbeat hiccups or standby mode.
  const warmTimer = setInterval(warmPushConnections, WARM_REFRESH_INTERVAL_MS);
  warmTimer.unref();
  let standbyBooted = false;
  // Independent of seat history and notification delivery. Never block the feed.
  const standby = process.env.POLL_STANDBY === "true" ? setInterval(() => {
    void refreshStandby();
  }, WARM_REFRESH_INTERVAL_MS) : undefined;
  if (optimisticPush) console.log("[poll-worker] guarded parallel push enabled (45s standby lease + fresh subscription cache)");
  if (ping) console.log("[health] external monitoring enabled");
  const history = process.env.SEAT_HISTORY_ENABLED === "true" ? new SeatObservations(async batch => {
    const { error } = await supabaseAdmin.from("seat_openings").upsert(batch)
      .abortSignal(AbortSignal.timeout(5000));
    if (error) throw error;
  }, async spans => {
    const { error } = await supabaseAdmin.from("seat_coverage").upsert(spans)
      .abortSignal(AbortSignal.timeout(5000));
    if (error) throw error;
  }) : null;
  console.log(history ? "[history] recording openings and feed coverage" : "[history] recording disabled");
  let minute = 0;
  const flush = (checkpoint: boolean) => history?.flush(checkpoint).catch(() => console.warn("[history] batch failed, will retry"));
  const historyTimer = history ? setInterval(() => void flush(++minute % 5 === 0), 60_000) : undefined;
  const pruneTimer = history ? setInterval(async () => {
    try {
      const { error } = await supabaseAdmin.from("seat_openings").delete()
        .lt("opened_ms", Date.now() - 30 * 86_400_000).abortSignal(AbortSignal.timeout(5000));
      if (error) throw error;
      const expired = await supabaseAdmin.from("seat_coverage").delete()
        .lt("end_ms", Date.now() - 31 * 86_400_000).abortSignal(AbortSignal.timeout(5000));
      if (expired.error) throw expired.error;
    } catch { console.warn("[history] expiration failed, will retry tomorrow"); }
  }, 86_400_000) : undefined;
  console.log("[poll-worker] public course-label preloading enabled");
  const decoder = new OpenFeedDecoder();
  const feeds = new SemesterPoller(
    (term, signal, timeoutMs) => fetchOpenIndexes(term, "NB", signal, timeoutMs, decoder),
    async (term, openSet, feedMs) => {
      const observedAt = Date.now();
      // Use the current shared snapshot; this callback performs no watch-list/revision read.
      // Every send and closure still needs its exact atomic database claim.
      const result = await pollOnce({ suppliedFeed: { term, openSet, feedMs }, watchPositions,
        labelCache, warmLabels: false, deliveryPool, directClaim, optimisticPush, onOpening: preconnectPush, onOpeningBatch: preconnectPushBatch, watchHints,
        watchSource: {
          // Snapshot membership. Claims replace watch objects in the live array.
          read: async () => watchHints.slice(),
          put: row => {
            watchSync.source.put(row);
            const position = watchPositions.get(row.id);
            if (position !== undefined) watchHints[position] = { ...row };
          },
          invalidate: () => watchSync.source.invalidate(),
        },
      });
      health.success(term, observedAt);
      if (optimisticPush && !standbyBooted && health.ready(observedAt)) {
        standbyBooted = true;
        void refreshStandby();
      }
      history?.observe(term, openSet, observedAt);
      if (result.closedAgain > 0) console.log(`[poll-worker] ${result.closedAgain} watch(es) closed again`);
      // Dispatch openings before warming public metadata, across the full watch set.
      labelCache.warm(labelKeys);
    },
    (term, error, detail) => console.error(`[poll-worker] fetch/dispatch failed (${detail}) for ${termLabel(term)}: ${error instanceof Error ? error.message : String(error)}`),
  );
  stopFeeds = () => { void feeds.close(); };
  console.log("[poll-worker] independent semester feeds enabled (maximum 4 in flight)");

  while (!stopping) {
    const startedAt = performance.now();
    iteration++;
    try {
      const readStarted = performance.now();
      watchHints = await watchSync.source.read();
      labelKeys = watchHints.map(watch => ({ year: watch.term_year, code: watch.term_code, index: watch.index_number }));
      if (labelKeys.length > 0) labelCache.warm(labelKeys);
      const watchReadMs = performance.now() - readStarted;
      consecutiveFailures = feeds.failureBackoff;
      const terms = new Map<string, Term>();
      watchPositions.clear();
      for (const [position, watch] of watchHints.entries()) {
        watchPositions.set(watch.id, position);
        const term = { year: watch.term_year, code: watch.term_code };
        terms.set(termKey(term), term);
      }
      feeds.reconcile([...terms.values()]);
      const keys = new Set(terms.keys());
      health.sync(keys, Date.now());
      history?.retain(keys);
      if (watchHints.length === 0) labelCache.warm([]);
      if (iteration % HEARTBEAT_EVERY === 0) {
        const loop = loopHealth.snapshot();
        console.log(`[poll-worker] alive — iteration ${iteration}, ${watchHints.length} watch(es) tracked, current watch cycle ${Math.round(performance.now() - startedAt)}ms, previous watch cycles avg ${Math.round(cycleTotalMs / Math.max(1, iteration - 1))}ms, max ${Math.round(longestCycleMs)}ms`);
        console.log(`[poll-worker] reads — watches ${Math.round(watchReadMs)}ms, latest feed ${Math.round(feeds.lastMs)}ms, maximum feed ${Math.round(feeds.maxMs)}ms; feeds ${feeds.active}/${feeds.limit} in flight, ${feeds.completed} completed, ${feeds.errors} failures`);
        console.log(`[poll-worker] deliveries — ${deliveryPool.active}/${deliveryPool.limit} in flight, ${deliveryPool.failures} task failures${directClaim ? `; direct claims ${JSON.stringify(directClaim.stats())}` : ""}; loop p99 ${loop.p99Ms}ms max ${loop.maxMs}ms${loop.gcCount ? `, gc ${loop.gcCount}x max ${loop.gcMaxMs}ms` : ""}`);
        console.log(`[poll-worker] watch bandwidth — ${JSON.stringify(watchSync.stats())}`);
      }
    } catch (err) {
      consecutiveFailures++;
      console.error(`[poll-worker] iteration failed (${consecutiveFailures} in a row):`, err);
    }

    // Shared watch checks remain sequential and keep their existing budget.
    // Semester requests run independently at that same target cadence.
    const cycleMs = performance.now() - startedAt;
    cycleTotalMs += cycleMs;
    longestCycleMs = Math.max(longestCycleMs, cycleMs);
    const delay = pollDelay(cycleMs, consecutiveFailures);
    await sleep(delay);
  }

  stopMonitor?.();
  loopHealth.close();
  if (standby) clearInterval(standby);
  clearInterval(warmTimer);
  clearInterval(historyTimer);
  clearInterval(pruneTimer);
  if (claimKeepAlive) clearInterval(claimKeepAlive);
  await feeds.close();
  await deliveryPool.idle();
  closePushTransport();
  await directClaim?.close();
  closeSupabaseTransport();
  await labelCache.idle();
  await watchSync.close();
  await history?.drain().catch(() => console.warn("[history] final upload failed, coverage may be incomplete"));
  console.log("[poll-worker] stopping (signal received)");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("[poll-worker] fatal:", err);
    process.exit(1);
  },
);
