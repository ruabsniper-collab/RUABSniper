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
// This does NOT replace web/api/poll.ts + the cron-job.org 1-minute ping —
// that path keeps running as a slower fallback. If this worker's VM is ever
// down (reboot, host maintenance, connectivity blip), the 1-minute path
// still catches every open/close within 60s instead of a silent gap. Both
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
import { termLabel } from "../lib/term.js";
import type { Term } from "../lib/term.js";
import { POLL_INTERVAL_MS, POLL_JITTER_MS, pollDelay } from "../lib/pollTiming.js";
import { DeliveryPool } from "../lib/deliveryPool.js";
import type { WatchRow } from "../lib/pollOnce.js";
import { createWorkerWatches } from "../lib/workerWatches.js";

const HEARTBEAT_EVERY = 60;

let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  console.log(`[poll-worker] starting, base interval ${POLL_INTERVAL_MS}ms + up to ${POLL_JITTER_MS}ms jitter`);

  let consecutiveFailures = 0;
  let iteration = 0;
  let prefetchTerms: Term[] = [];
  let watchHints: WatchRow[] = [];
  let cycleTotalMs = 0;
  let longestCycleMs = 0;
  const labelCache = createWorkerLabelCache();
  const deliveryPool = new DeliveryPool();
  const watchSync = createWorkerWatches();
  console.log("[poll-worker] public course-label preloading enabled");

  while (!stopping) {
    const startedAt = performance.now();
    let requestedDelayMs = 0;
    iteration++;
    try {
      const result = await pollOnce({ prefetchTerms, labelCache, deliveryPool, watchHints, watchSource: watchSync.source, onWatches: watches => { watchHints = watches; } });
      requestedDelayMs = Math.max(0, ...result.termErrors.map(error => error.retryAfterMs));
      prefetchTerms = [...result.termsChecked, ...result.termErrors].map(item => item.term);
      // A failed feed is reported in the result rather than thrown.
      // Back off when every requested term fails; keep successful terms moving.
      const allTermsFailed = result.termErrors.length > 0 && result.termsChecked.length === 0;
      consecutiveFailures = allTermsFailed ? consecutiveFailures + 1 : 0;

      for (const { term, message } of result.termErrors) {
        console.error(`[poll-worker] fetch failed for ${termLabel(term)}: ${message}`);
      }
      if (result.closedAgain > 0) {
        console.log(`[poll-worker] ${result.closedAgain} watch(es) closed again`);
      }
      if (iteration % HEARTBEAT_EVERY === 0) {
        console.log(`[poll-worker] alive — iteration ${iteration}, ${result.checked} watch(es) tracked, current cycle ${Math.round(performance.now() - startedAt)}ms, previous cycles avg ${Math.round(cycleTotalMs / Math.max(1, iteration - 1))}ms, max ${Math.round(longestCycleMs)}ms`);
        console.log(`[poll-worker] reads — watches ${Math.round(result.watchReadMs)}ms, slowest feed ${Math.round(Math.max(0, ...[...result.termsChecked, ...result.termErrors].map(item => item.feedMs)))}ms`);
        console.log(`[poll-worker] deliveries — ${deliveryPool.active}/${deliveryPool.limit} in flight, ${deliveryPool.failures} task failures`);
        console.log(`[poll-worker] watch bandwidth — ${JSON.stringify(watchSync.stats())}`);
      }
    } catch (err) {
      consecutiveFailures++;
      console.error(`[poll-worker] iteration failed (${consecutiveFailures} in a row):`, err);
    }

    // Include request time in the normal interval so each check doesn't
    // add another full sleep after its network round-trips. Keep checks
    // sequential and retain the full retry delay after failures.
    const cycleMs = performance.now() - startedAt;
    cycleTotalMs += cycleMs;
    longestCycleMs = Math.max(longestCycleMs, cycleMs);
    const delay = pollDelay(cycleMs, consecutiveFailures, Math.random(), requestedDelayMs);
    await sleep(delay);
  }

  await deliveryPool.idle();
  await labelCache.idle();
  await watchSync.close();
  console.log("[poll-worker] stopping (signal received)");
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error("[poll-worker] fatal:", err);
    process.exit(1);
  },
);
