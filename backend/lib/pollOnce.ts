// The core "check every watch, notify on closed->open" logic, factored out
// of scripts/poll-and-notify.ts so both the single-shot script and the
// persistent scripts/poll-worker.ts (see that file for why a loop exists at
// all) share one implementation instead of drifting apart.
//
// Deliberately silent by default (no console.log calls in here) — the
// worker calls this several times a second, and logging per-term
// "N open indexes" at that cadence would flood the log with tens of
// thousands of near-identical lines a day. Callers that want that detail
// (poll-and-notify.ts, run rarely) log the returned summary themselves.

import { measureSupabaseConnection, supabaseAdmin } from "./supabaseAdmin.js";
import { fetchOpenIndexes, SocFeedError } from "./soc.js";
import { canRetryPush, forgetPushOrigin, preparePushSubscriptions, rememberPushOrigin, sendPushToDevice, type PushSubscriptionLookup } from "./webPush.js";
import { termKey, type Term } from "./term.js";
import { CloseConfirmationState } from "../../web/server/closeConfirmation.js";
import { forEachConcurrent } from "../../web/server/concurrent.js";
import { createCycleLookup } from "../../web/server/cycleLookup.js";
import { createSubscriptionLookup } from "../../web/server/subscriptionLookup.js";
import { AlertTiming } from "../../web/server/alertTiming.js";
import { SectionLabelCache, type SectionLabelEntry } from "./sectionLabels.js";
import { readWatchPages } from "../../web/server/watchPages.js";
import type { DeliveryPool } from "./deliveryPool.js";
import type { DirectClaim } from "./directClaim.js";
import type { OptimisticPushState } from "./optimisticPush.js";

const closeConfirmations = new CloseConfirmationState();

export type WatchRow = {
  id: string;
  device_id: string;
  term_year: number;
  term_code: number;
  index_number: string;
  last_status: boolean;
  notified_at: string | null;
};

export async function loadWatches(): Promise<WatchRow[]> {
  return readWatchPages(async (after, limit) => {
    let query = supabaseAdmin.from("watches").select("id,device_id,term_year,term_code,index_number,last_status,notified_at").order("id").limit(limit);
    if (after) query = query.gt("id", after);
    const { data, error } = await query.abortSignal(AbortSignal.timeout(10_000));
    if (error) throw error;
    return (data ?? []) as WatchRow[];
  });
}

const LABEL_COLUMNS = "index_number,section_number,courses(subject_code,course_number,title,section_listings:raw->section_listings)";
type LabelRow = { index_number: string; section_number?: string; courses?: { subject_code?: string; course_number?: string; title?: string; section_listings?: Record<string, { title: string }> | null } | null };

function formatSectionLabel(indexNumber: string, row: LabelRow | null): string | undefined {
  const course = row?.courses;
  if (!course?.subject_code || !course.course_number || !course.title) return undefined;
  const title = course.section_listings?.[indexNumber]?.title ?? course.title;
  return `${course.subject_code}:${course.course_number} ${title} (sec ${row?.section_number ?? "?"}, index ${indexNumber})`;
}

/** One bounded background warm at a time, with two batches in flight at most. */
export function createWorkerLabelCache(): SectionLabelCache {
  return new SectionLabelCache(async keys => {
    const terms = new Map<string, { year: number; code: number; indexes: string[] }>();
    for (const key of keys) {
      const term = `${key.year}:${key.code}`;
      if (!terms.has(term)) terms.set(term, { year: key.year, code: key.code, indexes: [] });
      terms.get(term)!.indexes.push(key.index);
    }
    const batches = [...terms.values()].flatMap(term => Array.from({ length: Math.ceil(term.indexes.length / 100) }, (_, i) => ({ ...term, indexes: term.indexes.slice(i * 100, i * 100 + 100) })));
    const labels: SectionLabelEntry[] = [];
    await forEachConcurrent(batches, async batch => {
      const { data, error } = await supabaseAdmin.from("sections").select(LABEL_COLUMNS)
        .eq("term_year", batch.year).eq("term_code", batch.code).in("index_number", batch.indexes)
        .abortSignal(AbortSignal.timeout(2_000));
      if (error) return; // Keep successful batches and retry missing names on the next warm.
      for (const row of (data ?? []) as LabelRow[]) {
        const label = formatSectionLabel(row.index_number, row);
        if (label) labels.push({ year: batch.year, code: batch.code, index: row.index_number, label });
      }
    }, 2);
    return labels;
  });
}

async function sectionLabel(termYear: number, termCode: number, indexNumber: string): Promise<string> {
  const { data } = await supabaseAdmin
    .from("sections")
    .select(LABEL_COLUMNS)
    .eq("term_year", termYear)
    .eq("term_code", termCode)
    .eq("index_number", indexNumber)
    .abortSignal(AbortSignal.timeout(2_000)).maybeSingle();

  return formatSectionLabel(indexNumber, data as LabelRow | null) ?? `index ${indexNumber}`;
}

export type PollResult = {
  watchReadMs: number;
  checked: number;
  opened: number;
  closedAgain: number;
  openedLabels: string[];
  termsChecked: { term: Term; openCount: number; feedMs: number }[];
  termErrors: { term: Term; message: string; retryAfterMs: number; feedMs: number }[];
};

export async function pollOnce(options: { prefetchTerms?: Term[]; labelCache?: SectionLabelCache; deliveryPool?: DeliveryPool;
  directClaim?: DirectClaim;
  optimisticPush?: OptimisticPushState;
  onOpening?: (deviceId: string) => void;
  onOpeningBatch?: (deviceIds: string[]) => void;
  suppliedFeed?: { term: Term; openSet: ReadonlySet<string>; feedMs: number }; warmLabels?: boolean;
  watchHints?: WatchRow[]; onWatches?: (watches: WatchRow[]) => void;
  watchPositions?: ReadonlyMap<string, number>;
  watchSource?: { read(): Promise<WatchRow[]>; put(row: WatchRow): void; invalidate(): void } } = {}): Promise<PollResult> {
  // Include watch matching and connection preparation in live worker timings.
  const suppliedAt = options.suppliedFeed ? performance.now() : undefined;
  const labelLookup = createCycleLookup<string>();
  const subscriptionLookup = createSubscriptionLookup(preparePushSubscriptions);
  const earlySubscriptions = new Map<string, Promise<PushSubscriptionLookup>>();
  const preflightReads: Promise<unknown>[] = [];
  let dispatchHint: ((watch: WatchRow, openSet: ReadonlySet<string>, detectedAt: number) => Promise<void>) | undefined;
  type Feed = ({ ok: true; openSet: ReadonlySet<string> } | { ok: false; error: unknown }) & { feedMs: number };
  const feeds = new Map<string, Promise<Feed>>();
  const fetchFeed = (term: Term) => {
    const key = termKey(term);
    let request = feeds.get(key);
    if (!request) {
      // Handle failures immediately, including a prefetched term whose last
      // watch was removed while this read was in flight.
      const started = performance.now();
      if (options.suppliedFeed && termKey(options.suppliedFeed.term) !== key) throw new Error("Supplied feed semester mismatch");
      request = (options.suppliedFeed ? Promise.resolve(options.suppliedFeed.openSet) : fetchOpenIndexes(term)).then(openSet => {
        // Hints cannot authorize sends. The atomic claim must still match a currently existing
        // watch and its exact delivery generation, even when the watch-list read is still pending.
        // Bound speculative work to one batch of at most 32 devices per semester.
        const openingHints = (options.watchHints ?? []).filter(w => w.term_year === term.year && w.term_code === term.code &&
          openSet.has(w.index_number) && (!w.last_status || w.notified_at === null) &&
          !options.deliveryPool?.has(w.id) && canRetryPush(w.device_id));
        const devices = [...new Set(openingHints.map(w => w.device_id))]
          .slice(0, Math.max(0, (options.deliveryPool?.limit ?? 32) - (options.deliveryPool?.active ?? 0)))
          .filter(id => !earlySubscriptions.has(id));
        if (devices.length && !options.directClaim) {
          const read = preparePushSubscriptions(devices);
          preflightReads.push(read);
          for (const id of devices) earlySubscriptions.set(id, read.then(rows => rows.get(id)!));
        }
        if (devices.length && options.deliveryPool && dispatchHint) {
          options.onOpeningBatch?.(devices);
          const selected = new Set(devices);
          const detectedAt = suppliedAt ?? performance.now();
          for (const w of openingHints) {
            if (selected.has(w.device_id)) {
              const dispatch = dispatchHint;
              options.deliveryPool.tryStart(w.id, () => dispatch(w, openSet, detectedAt));
            }
          }
        }
        return { ok: true as const, openSet, feedMs: options.suppliedFeed?.feedMs ?? performance.now() - started };
      }, error => ({ ok: false as const, error, feedMs: performance.now() - started }));
      feeds.set(key, request);
    }
    return request;
  };
  // Previous watches are scheduling hints only. Seats and subscription data are fresh;
  // the atomic claim must still find the current watch and exact delivery generation.
  for (const term of (options.prefetchTerms ?? []).slice(0, 4)) void fetchFeed(term);
  try {
    const termsChecked: PollResult["termsChecked"] = [];
    const termErrors: PollResult["termErrors"] = [];
    let opened = 0;
    let closedAgain = 0;
    const openedLabels: string[] = [];
    // Start verified opening work as soon as its fresh feed arrives. The database claim,
    // rather than an old hint or the broad watch-list query, is the send authorization.
    dispatchHint = (watch, openSet, detectedAt) => processWatch(watch, openSet, detectedAt, false);
    const watchReadStarted = performance.now();
    const watches = await (options.watchSource?.read() ?? loadWatches());
    options.onWatches?.(watches.map(w => ({ ...w })));
    const watchReadMs = performance.now() - watchReadStarted;
    closeConfirmations.retain(options.watchPositions ?? new Set(watches.map(w => w.id)));
    if (watches.length === 0) {
      if (options.warmLabels !== false) options.labelCache?.warm([]);
      return { watchReadMs, checked: 0, opened: 0, closedAgain: 0, openedLabels: [], termsChecked: [], termErrors: [] };
    }

    const termsToCheck = new Map<string, Term>();
    // A supplied feed already identifies its semester. Avoid rebuilding the
    // same term key for every watch before starting the first delivery.
    if (options.suppliedFeed) {
      const { term } = options.suppliedFeed;
      if (watches.some(w => w.term_year === term.year && w.term_code === term.code))
        termsToCheck.set(termKey(term), term);
    } else {
      for (const w of watches) {
        const term = { year: w.term_year, code: w.term_code };
        termsToCheck.set(termKey(term), term);
      }
    }

    async function processWatch(w: WatchRow, openSet: ReadonlySet<string>, detectedAt: number, observedClosed?: boolean) {
      const isOpenNow = openSet.has(w.index_number);
      const confirmedClosed = observedClosed ?? closeConfirmations.observe(w.id, isOpenNow, w.last_status, w.notified_at);

      if (isOpenNow && (!w.last_status || w.notified_at === null)) {
        // Open + null notified_at means a previous delivery failed. Back off
        // that device without slowing feed checks or other devices' alerts.
        if (w.last_status && !canRetryPush(w.device_id)) return;
        if (options.optimisticPush?.wasRecentlySent(w.id)) return;
        const timing = new AlertTiming(detectedAt);
        const setupAt = performance.now();
        const cachedLabel = options.labelCache?.get({ year: w.term_year, code: w.term_code, index: w.index_number });
        // closed -> open: notify just this watch's device, right away.
        //
        // This UPDATE ... WHERE last_status = false is the atomic claim on
        // "am I the one who gets to notify for this flip" -- poll-worker.ts's
        // loop and web/api/poll.ts's 1-minute cron both run against the same
        // watches table at once, by design (see poll-worker.ts's comment),
        // and a plain read-then-send-then-write let both of them read
        // last_status=false in the same window and both send a push before
        // either write landed -- confirmed as the actual cause of duplicate
        // "seat opened" notifications in production, not just a theoretical
        // race. Postgres serializes concurrent UPDATEs to the same row, so
        // exactly one caller's WHERE clause still matches and gets a row
        // back; only that one is allowed to send. The loser affects zero
        // rows and silently skips -- no error, no double-notify.
        // Pending retries instead compare last_status=true AND notified_at
        // IS NULL; claiming sets a timestamp so concurrent retries also lose.
        const claimedAt = new Date().toISOString();
        const connectAt = performance.now();
        options.onOpening?.(w.device_id);
        const connectEnd = performance.now();
        const runRestClaim = () => {
          let claim = supabaseAdmin
            .from("watches")
            .update({ last_status: true, notified_at: claimedAt })
            .eq("id", w.id)
            .eq("device_id", w.device_id)
            .eq("last_status", w.last_status);
          claim = w.notified_at === null ? claim.is("notified_at", null) : claim.eq("notified_at", w.notified_at);
          return measureSupabaseConnection(() => claim.select("id").abortSignal(AbortSignal.timeout(10_000)));
        };

        // Only overlap push with the DB claim when the primary standby lease is
        // confirmed fresh, it is a brand-new closed->open flip, the label is
        // cached, and we hold a fresh in-memory subscription for this device.
        const optimisticSub = options.optimisticPush && !w.last_status && cachedLabel !== undefined &&
          options.optimisticPush.isPrimaryReady() && canRetryPush(w.device_id)
          ? options.optimisticPush.getSubscription(w.device_id)
          : null;
        if (optimisticSub && cachedLabel !== undefined) {
          const payload = {
            title: "A seat opened up!",
            body: cachedLabel,
            url: `/register?index=${w.index_number}&label=${encodeURIComponent(cachedLabel)}&year=${w.term_year}&code=${w.term_code}`,
          };
          let pushDoneMs: number | undefined;
          const runClaim = async () => {
            if (options.directClaim) {
              const direct = await timing.measure("claim", () => options.directClaim!.claim(w, claimedAt).then(
                value => ({ ok: true as const, value }),
                error => ({ ok: false as const, error }),
              ));
              if (direct.ok) {
                const sub = direct.value.subscription;
                if (sub && !sub.error) {
                  if (sub.data?.endpoint) rememberPushOrigin(w.device_id, sub.data.endpoint);
                  else forgetPushOrigin(w.device_id);
                  options.optimisticPush?.updateSubscription(w.device_id, sub.data ?? null);
                }
                return {
                  claimed: direct.value.claimed ? [{ id: w.id }] : [],
                  claimErr: null as unknown,
                  claimConnection: { reused: direct.value.reused, transport: "database" as const },
                };
              }
            }
            const rest = await timing.measure("claim", runRestClaim);
            return {
              claimed: rest.value.data,
              claimErr: rest.value.error,
              claimConnection: rest.connection ? { ...rest.connection, transport: "rest" as const } : { reused: false, transport: "rest" as const },
            };
          };
          // Capture synchronous work separately. Stage durations overlap and
          // cannot explain why another recipient waited for this JS turn.
          const claimAt = performance.now();
          const pendingClaim = runClaim().catch(error => ({ claimed: null as { id: string }[] | null, claimErr: error as unknown, claimConnection: undefined }));
          const pushAt = performance.now();
          const pendingPush = timing.measure("push", async () => {
            const res = await sendPushToDevice(w.device_id, payload, { data: optimisticSub, error: null });
            pushDoneMs = Math.max(0, Math.round(performance.now() - detectedAt));
            return res;
          });
          const syncEnd = performance.now();
          const [claimOutcome, delivery] = await Promise.all([pendingClaim, pendingPush]);
          const syncMs = {
            setup: Math.round(claimAt - setupAt),
            preconnect: Math.round(connectEnd - connectAt),
            claim: Math.round(pushAt - claimAt),
            push: Math.round(syncEnd - pushAt),
          };
          const { claimed, claimErr, claimConnection } = claimOutcome;
          const logParallel = (outcome: Parameters<AlertTiming["summary"]>[0], extra: Record<string, unknown> = {}) =>
            console.log(`[alert-timing] ${JSON.stringify({ runtime: "worker", year: w.term_year, term: w.term_code, index: w.index_number, labelCached: true, subscriptionPrefetched: true, parallelPush: true, syncMs, ...(pushDoneMs !== undefined ? { pushDoneMs } : {}), ...(claimConnection ? { claimConnection } : {}), ...extra, ...timing.summary(outcome) })}`);
          if (delivery === "skipped") {
            options.optimisticPush?.updateSubscription(w.device_id, null);
          }
          if (claimErr) {
            if (delivery === "sent") {
              // Suppress local re-sends immediately, then best-effort persist
              // the claim via REST so no later poll cycle can send a duplicate.
              options.optimisticPush?.markSent(w.id);
              options.watchSource?.put({ ...w, last_status: true, notified_at: claimedAt });
              opened++;
              openedLabels.push(`${cachedLabel} (device ${w.device_id})`);
              if (options.deliveryPool) console.log(`[poll-worker] OPENED: ${cachedLabel} (device ${w.device_id})`);
              let claimRecovered = false;
              try {
                const retry = await runRestClaim();
                claimRecovered = !retry.value.error;
              } catch { claimRecovered = false; }
              logParallel("accepted", { claimRecovered });
              return;
            }
            options.watchSource?.invalidate();
            logParallel("claim-error");
            throw claimErr;
          }
          if (claimed && claimed.length > 0) {
            options.watchSource?.put({ ...w, last_status: true, notified_at: claimedAt });
            opened++;
            openedLabels.push(`${cachedLabel} (device ${w.device_id})`);
            if (options.deliveryPool) console.log(`[poll-worker] OPENED: ${cachedLabel} (device ${w.device_id})`);
            logParallel(delivery === "sent" ? "accepted" : delivery);
            if (delivery === "retry") {
              const { data: released, error } = await supabaseAdmin.from("watches")
                .update({ notified_at: null })
                .eq("id", w.id).eq("last_status", true).eq("notified_at", claimedAt).select("id").abortSignal(AbortSignal.timeout(10_000));
              if (error) { options.watchSource?.invalidate(); throw error; }
              if (released?.length) options.watchSource?.put({ ...w, last_status: true, notified_at: null });
              else options.watchSource?.invalidate();
            }
          } else {
            options.watchSource?.invalidate();
            if (delivery === "sent") {
              options.optimisticPush?.markSent(w.id);
              console.warn(`[poll-worker] optimistic push accepted without claim for watch ${w.id} (device ${w.device_id})`);
              logParallel("accepted", { claimWon: false });
            } else {
              logParallel(delivery);
            }
          }
          return;
        }

        let claimed: { id: string }[] | null = null;
        let claimErr: unknown = null;
        let claimConnection: { reused: boolean; transport?: "database" | "rest" } | undefined;
        let label = cachedLabel;
        let subscription: PushSubscriptionLookup | undefined;
        let usedDirectClaim = false;
        if (options.directClaim) {
          const [directResult, resolvedLabel] = await Promise.all([
            timing.measure("claim", () => options.directClaim!.claim(w, claimedAt).then(
              value => ({ ok: true as const, value }),
              error => ({ ok: false as const, error }),
            )),
            timing.measure("label", () => cachedLabel !== undefined ? Promise.resolve(cachedLabel) : labelLookup(`${w.term_year}:${w.term_code}:${w.index_number}`, () => sectionLabel(w.term_year, w.term_code, w.index_number).catch(() => `index ${w.index_number}`))),
          ]);
          label = resolvedLabel;
          if (directResult.ok) {
            usedDirectClaim = true;
            claimed = directResult.value.claimed ? [{ id: w.id }] : [];
            subscription = directResult.value.subscription;
            if (subscription && !subscription.error) {
              if (subscription.data?.endpoint) rememberPushOrigin(w.device_id, subscription.data.endpoint);
              else forgetPushOrigin(w.device_id);
            }
            claimConnection = { reused: directResult.value.reused, transport: "database" };
          }
        }
        if (!usedDirectClaim) {
          const [restClaim, resolvedLabel, resolvedSub] = await Promise.all([
            timing.measure("claim", runRestClaim),
            label !== undefined
              ? Promise.resolve(label)
              : timing.measure("label", () => labelLookup(`${w.term_year}:${w.term_code}:${w.index_number}`, () => sectionLabel(w.term_year, w.term_code, w.index_number).catch(() => `index ${w.index_number}`))),
            timing.measure("subscription", () => earlySubscriptions.get(w.device_id) ?? subscriptionLookup(w.device_id)),
          ]);
          claimed = restClaim.value.data;
          claimErr = restClaim.value.error;
          claimConnection = restClaim.connection ? { ...restClaim.connection, transport: "rest" } : { reused: false, transport: "rest" };
          label = resolvedLabel;
          subscription = resolvedSub;
        }
        const safeLabel = label ?? `index ${w.index_number}`;
        const logTiming = (outcome: Parameters<AlertTiming["summary"]>[0]) => console.log(`[alert-timing] ${JSON.stringify({ runtime: "worker", year: w.term_year, term: w.term_code, index: w.index_number, labelCached: cachedLabel !== undefined, subscriptionPrefetched: usedDirectClaim || earlySubscriptions.has(w.device_id), ...(claimConnection ? { claimConnection } : {}), ...timing.summary(outcome) })}`);
        if (claimErr) { options.watchSource?.invalidate(); logTiming("claim-error"); throw claimErr; }
        if (claimed && claimed.length > 0) {
          options.watchSource?.put({ ...w, last_status: true, notified_at: claimedAt });
          if (!w.last_status) opened++;
          if (!w.last_status) openedLabels.push(`${safeLabel} (device ${w.device_id})`);
          if (!w.last_status && options.deliveryPool) console.log(`[poll-worker] OPENED: ${safeLabel} (device ${w.device_id})`);
          const delivery = await timing.measure("push", () => sendPushToDevice(w.device_id, {
            title: "A seat opened up!",
            body: safeLabel,
            // year/code let RegisterPage fetch this exact section instead of
            // guessing "whichever term has this index number most recently"
            // -- see web/src/lib/courses.ts's getSectionByIndex comment for
            // why that guess is a real risk once more than one term is
            // active at once (now normal, since Search added a term picker).
            url: `/register?index=${w.index_number}&label=${encodeURIComponent(safeLabel)}&year=${w.term_year}&code=${w.term_code}`,
          }, subscription));
          logTiming(delivery === "sent" ? "accepted" : delivery);
          if (delivery === "retry") {
            // Release only this attempt's claim. Retain the truthful OPEN
            // status, and let the next eligible cycle retry while still open.
            const { data: released, error } = await supabaseAdmin.from("watches")
              .update({ notified_at: null })
              .eq("id", w.id).eq("last_status", true).eq("notified_at", claimedAt).select("id").abortSignal(AbortSignal.timeout(10_000));
            if (error) { options.watchSource?.invalidate(); throw error; }
            if (released?.length) options.watchSource?.put({ ...w, last_status: true, notified_at: null });
            else options.watchSource?.invalidate();
          }
        } else options.watchSource?.invalidate(); // A removed/changed watch must not remain a stale candidate.
      } else if (confirmedClosed) {
        // Re-arm only after sustained closure, and only for the generation
        // we read. A delayed close must not erase a newer opening claim.
        let closing = supabaseAdmin.from("watches").update({ last_status: false, notified_at: null })
          .eq("id", w.id).eq("device_id", w.device_id).eq("last_status", true);
        closing = w.notified_at === null ? closing.is("notified_at", null) : closing.eq("notified_at", w.notified_at);
        const { data: closed, error } = await closing.select("id").abortSignal(AbortSignal.timeout(10_000));
        if (error) { options.watchSource?.invalidate(); throw error; }
        closedAgain += closed?.length ?? 0;
        if (closed?.length) {
          options.optimisticPush?.forgetSent(w.id);
          options.watchSource?.put({ ...w, last_status: false, notified_at: null });
        }
        else options.watchSource?.invalidate();
      }
    }

    await forEachConcurrent([...termsToCheck.values()], async term => {
      let openSet: ReadonlySet<string>;
      let feedMs = 0;
      try {
        const feed = await fetchFeed(term);
        feedMs = feed.feedMs;
        if (!feed.ok) throw feed.error;
        openSet = feed.openSet;
        termsChecked.push({ term, openCount: openSet.size, feedMs });
      } catch (err) {
        termErrors.push({ term, message: err instanceof Error ? err.message : String(err), retryAfterMs: err instanceof SocFeedError ? err.retryAfterMs : 0, feedMs });
        return;
      }
      const detectedAt = suppliedAt ?? performance.now();
      const termWatches = watches.filter(w => w.term_year === term.year && w.term_code === term.code);
      if (options.deliveryPool) {
        const pool = options.deliveryPool;
        // A long list of closure updates must not take every slot before a new opening.
        // Queue only confirmed closures locally. No sorting or repeated set
        // lookups for thousands of unchanged watches on every seat check.
        const closures: WatchRow[] = [];
        for (const w of termWatches) {
          if (pool.has(w.id)) continue;
          const isOpen = openSet.has(w.index_number);
          const closed = closeConfirmations.observe(w.id, isOpen, w.last_status, w.notified_at);
          if (isOpen && (!w.last_status || w.notified_at === null) && canRetryPush(w.device_id))
            pool.tryStart(w.id, () => processWatch(w, openSet, detectedAt, false));
          else if (closed) closures.push(w);
        }
        for (const w of closures) {
          if (pool.active >= pool.limit) break;
          pool.tryStart(w.id, () => processWatch(w, openSet, detectedAt, true));
        }
      } else {
        // One-shot/serverless callers must finish their work before exiting.
        await forEachConcurrent(termWatches, w => processWatch(w, openSet, detectedAt), 16);
      }
    }, 4);

    // Start public metadata work after current openings have been dispatched.
    // It may span cycles, but has no authority over watch or delivery state.
    if (options.warmLabels !== false) options.labelCache?.warm(watches.map(w => ({ year: w.term_year, code: w.term_code, index: w.index_number })));
    return { watchReadMs, checked: watches.length, opened, closedAgain, openedLabels, termsChecked, termErrors };
  } finally {
    // A failed watch read or removed semester must not leave feed work
    // running past this cycle and overlap the next one.
    await Promise.all(feeds.values());
    // A one-shot invocation cannot leave unfinished reads after returning.
    // Persistent worker deliveries own their in-flight reads; awaiting here would undo the overlap.
    if (!options.deliveryPool) await Promise.all(preflightReads);
  }
}
