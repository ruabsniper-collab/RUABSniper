// The 1-minute poller — a Vercel serverless function instead of a GitHub
// Actions script, triggered by an external free cron-ping service (e.g.
// cron-job.org) hitting this URL every minute. GitHub Actions' own
// scheduler was the actual bottleneck, not our code: verified live, its
// */5 * * * * cron was really landing 9-21 minutes apart under GitHub's
// free-tier runner queue, and Cloudflare Workers' free 10ms-CPU-per-request
// cap is too tight for this workload (SOC fetch + parse, several Supabase
// round-trips, VAPID/push encryption). A Vercel serverless function has no
// such queue -- it runs immediately when hit over HTTP -- so moving the
// trigger to an external per-minute pinger is the actual fix.
//
// Deliberately self-contained rather than importing from backend/ — this
// deploys as part of the `web` Vercel project, a separate deployable from
// backend/, so the handful of things it needs (Term helpers, SOC's
// openSections endpoint, sending one push) are duplicated here rather than
// reaching across a project boundary Vercel doesn't build.
//
// One-time setup (see README): add SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
// VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, and POLL_SECRET as
// server-side (non-VITE_-prefixed) environment variables on the Vercel project
// — those never reach the client bundle, only this server-side function.
// Then point a free per-minute cron-ping service at
// https://<your-domain>/api/poll?secret=<POLL_SECRET>.

import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";
import { PushRetryState, type PushDeliveryResult } from "../server/pushRetry.js";
import { forEachConcurrent } from "../server/concurrent.js";
import { createCycleLookup } from "../server/cycleLookup.js";
import { createSubscriptionLookup, type PushSubscriptionLookup, type PushSubscriptionRow } from "../server/subscriptionLookup.js";
import { AlertTiming } from "../server/alertTiming.js";
import { readWatchPages } from "../server/watchPages.js";
import { PushTransport } from "../server/pushTransport.js";
import { buildPushMessage } from "../server/pushMessage.js";

const pushRetries = new PushRetryState();
const pushTransport = new PushTransport();

// Minimal local stand-ins for @vercel/node's request/response types --
// pulling in the real package for two type names isn't worth it: its
// current version drags in transitive deps (ajv, path-to-regexp, undici)
// with several known advisories, none of which actually run in production
// since this is a type-only import anyway (Vercel's platform provides the
// real runtime regardless of what we depend on here).
import { shouldStandDown } from "../server/standby.js";
type VercelRequest = { method?: string; query: Record<string, string | string[] | undefined>; headers?: { authorization?: string } };
type VercelResponse = { status: (code: number) => { json: (body: unknown) => void } };

const REQUEST_TIMEOUT_MS = 20_000;
const SOC_BASE = "https://classes.rutgers.edu/soc/api";
const TERM_CODES = { WINTER: 0, SPRING: 1, SUMMER: 7, FALL: 9 } as const;

type Term = { year: number; code: number };
function termKey(t: Term): string {
  return `${t.year}-${t.code}`;
}
function termLabel(t: Term): string {
  const name =
    t.code === TERM_CODES.SPRING ? "Spring" : t.code === TERM_CODES.SUMMER ? "Summer" : t.code === TERM_CODES.FALL ? "Fall" : "Winter";
  return `${name} ${t.year}`;
}

/** Mirrors backend/lib/soc.ts's fetchOpenIndexes — the lightweight "just the open ones" endpoint. */
async function fetchOpenIndexes(term: Term, campus = "NB"): Promise<Set<string>> {
  const url = `${SOC_BASE}/openSections.json?year=${term.year}&term=${term.code}&campus=${campus}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "ruabsniper/0.1 (personal course tracker)" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`SOC openSections.json ${res.status} ${res.statusText} (${url})`);
  const data = (await res.json()) as unknown;
  if (!Array.isArray(data) || !data.every((index) => /^[0-9]{1,6}$/.test(String(index)))) {
    throw new Error("Invalid Rutgers open-seat response");
  }
  return new Set(data.map(String));
}

type WatchRow = {
  id: string;
  device_id: string;
  term_year: number;
  term_code: number;
  index_number: string;
  last_status: boolean;
  notified_at: string | null;
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const labelLookup = createCycleLookup<string>();
  const secret = process.env.POLL_SECRET;
  const backupSecret = process.env.POLL_BACKUP_SECRET;
  const standbyEnabled = process.env.POLL_STANDBY === "true";
  const authorization = req.headers?.authorization;
  const primaryAuthorized = !!secret && (req.query.secret === secret || authorization === "Bearer " + secret);
  const backupAuthorized = standbyEnabled && req.method === "POST" && !!backupSecret && authorization === "Bearer " + backupSecret;
  if (!primaryAuthorized && !backupAuthorized) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    res.status(500).json({ error: "Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY" });
    return;
  }
  const supabaseAdmin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  if (standbyEnabled && await shouldStandDown(() =>
    supabaseAdmin.rpc("poll_primary_ready", {renew:false}).abortSignal(AbortSignal.timeout(3000)))) {
    res.status(200).json({ standby:true, checked:0 });
    return;
  }

  const vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
  const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
  const vapidSubject = process.env.VAPID_SUBJECT;
  const pushConfigured = Boolean(vapidPublicKey && vapidPrivateKey && vapidSubject);
  if (pushConfigured) webpush.setVapidDetails(vapidSubject!, vapidPublicKey!, vapidPrivateKey!);

  const prepareSubscription = createSubscriptionLookup(async deviceIds => {
    try {
      const { data, error } = await supabaseAdmin.from("push_subscriptions").select("device_id,endpoint,p256dh,auth,app_origin")
        .in("device_id", deviceIds).abortSignal(AbortSignal.timeout(10_000));
      const rows = new Map((data ?? []).map(row => [row.device_id, row]));
      return new Map(deviceIds.map(id => [id, { data: rows.get(id) ?? null, error }]));
    } catch (error) { return new Map(deviceIds.map(id => [id, { data: null, error }])); }
  });

  async function sendPushToDevice(deviceId: string, payload: { title: string; body: string; url: string }, prepared?: PushSubscriptionLookup): Promise<PushDeliveryResult> {
    if (!pushRetries.canAttempt(deviceId)) return "retry";
    let attempted: PushSubscriptionRow | undefined;
    try {
      if (!pushConfigured) {
        console.warn("[poll] VAPID_* not set — skipping push send");
        return pushRetries.failed(deviceId);
      }
      const { data, error } = prepared ?? await prepareSubscription(deviceId);
      if (error) {
        console.error(`[poll] failed to look up subscription for ${deviceId}:`, error);
        return pushRetries.failed(deviceId);
      }
      if (!data) {
        console.log(`[poll] no push subscription for device ${deviceId}: ${payload.body}`);
        pushRetries.reset(deviceId);
        return "skipped";
      }

      attempted = data;
      const { value: response, connection } = await pushTransport.measure(agent => webpush.sendNotification(
        { endpoint: data.endpoint, keys: { p256dh: data.p256dh, auth: data.auth } },
        JSON.stringify(buildPushMessage(payload, data.app_origin ?? undefined)),
        { urgency: "high", timeout: 10_000, agent },
      ));
      pushRetries.reset(deviceId);
      console.log(`[poll] push accepted (${response.statusCode}) for device ${deviceId}: ${payload.body}; connection ${JSON.stringify(connection)}`);
      return "sent";
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) {
        if (attempted) {
          const { data: removed, error } = await supabaseAdmin.from("push_subscriptions").delete().eq("device_id", deviceId)
            .eq("endpoint", attempted.endpoint).eq("p256dh", attempted.p256dh).eq("auth", attempted.auth)
            .select("device_id").abortSignal(AbortSignal.timeout(10_000));
          if (error || !removed?.length) return pushRetries.failed(deviceId);
        }
        pushRetries.reset(deviceId);
        return "skipped";
      } else {
        console.error(`[poll] push failed for device ${deviceId} (${statusCode ?? "network/configuration"}); will retry: ${payload.body}`);
        return pushRetries.failed(deviceId, (err as { headers?: { "retry-after"?: string } }).headers?.["retry-after"]);
      }
    }
  }

  async function sectionLabel(termYear: number, termCode: number, indexNumber: string): Promise<string> {
    const { data } = await supabaseAdmin
      .from("sections")
      .select("section_number, courses(subject_code, course_number, title, section_listings:raw->section_listings)")
      .eq("term_year", termYear)
      .eq("term_code", termCode)
      .eq("index_number", indexNumber)
      .maybeSingle();
    const course = (data as { courses?: { subject_code?: string; course_number?: string; title?: string; section_listings?: Record<string, { title: string }> | null } | null })
      ?.courses;
    if (!course) return `index ${indexNumber}`;
    const title = course.section_listings?.[indexNumber]?.title ?? course.title;
    return `${course.subject_code}:${course.course_number} ${title} (sec ${
      (data as { section_number?: string })?.section_number ?? "?"
    }, index ${indexNumber})`;
  }

  let watches: WatchRow[];
  try {
    watches = await readWatchPages(async (after, limit) => {
      let query = supabaseAdmin.from("watches").select("*").order("id").limit(limit);
      if (after) query = query.gt("id", after);
      const { data, error } = await query.abortSignal(AbortSignal.timeout(10_000));
      if (error) throw error;
      return (data ?? []) as WatchRow[];
    });
  } catch {
    res.status(500).json({ error: "Couldn't read the complete watch list." });
    return;
  }
  if (watches.length === 0) {
    res.status(200).json({ opened: 0, closedAgain: 0, checked: 0, note: "no active watches" });
    return;
  }

  const termsToCheck = new Map<string, Term>();
  for (const w of watches) termsToCheck.set(termKey({ year: w.term_year, code: w.term_code }), { year: w.term_year, code: w.term_code });

  const termErrors: string[] = [];

  let opened = 0;
  let closedAgain = 0;
  const closingCandidates: WatchRow[] = [];

  async function processWatch(w: WatchRow, openSet: Set<string>, detectedAt: number) {
    const isOpenNow = openSet.has(w.index_number);

    if (isOpenNow && (!w.last_status || w.notified_at === null)) {
      if (w.last_status && !pushRetries.canAttempt(w.device_id)) return;
      const timing = new AlertTiming(detectedAt);
      // Atomic claim via UPDATE ... WHERE last_status = false -- this
      // duplicates backend/lib/pollOnce.ts's own version of the same guard
      // (see its comment for the full story: this endpoint and
      // poll-worker.ts's persistent loop run concurrently by design, and a
      // plain read-then-send-then-write let both notify for the same
      // flip). Keep both copies in sync if this logic ever changes.
      const claimedAt = new Date().toISOString();
      let claim = supabaseAdmin
        .from("watches")
        .update({ last_status: true, notified_at: claimedAt })
        .eq("id", w.id)
        .eq("device_id", w.device_id)
        .eq("last_status", w.last_status);
      claim = w.notified_at === null ? claim.is("notified_at", null) : claim.eq("notified_at", w.notified_at);
      const [{ data: claimed, error: claimErr }, label, subscription] = await Promise.all([
        timing.measure("claim", () => claim.select("id")),
        timing.measure("label", () => labelLookup(`${w.term_year}:${w.term_code}:${w.index_number}`, () => sectionLabel(w.term_year, w.term_code, w.index_number).catch(() => `index ${w.index_number}`))),
        timing.measure("subscription", () => prepareSubscription(w.device_id)),
      ]);
      const logTiming = (outcome: Parameters<AlertTiming["summary"]>[0]) => console.log(`[alert-timing] ${JSON.stringify({ runtime: "fallback", year: w.term_year, term: w.term_code, index: w.index_number, ...timing.summary(outcome) })}`);
      if (claimErr) {
        logTiming("claim-error");
        console.error(`[poll] failed to claim watch ${w.id}:`, claimErr);
        return;
      }
      if (claimed && claimed.length > 0) {
        if (!w.last_status) opened++;
        const delivery = await timing.measure("push", () => sendPushToDevice(w.device_id, {
          title: "A seat opened up!",
          body: label,
          // year/code let RegisterPage fetch this exact section instead of
          // guessing "most recent term for this index" -- mirrors
          // backend/lib/pollOnce.ts's copy of this same fix, see its
          // comment. Keep both in sync if this logic ever changes.
          url: `/register?index=${w.index_number}&label=${encodeURIComponent(label)}&year=${w.term_year}&code=${w.term_code}`,
        }, subscription));
        logTiming(delivery === "sent" ? "accepted" : delivery);
        if (delivery === "retry") {
          const { error } = await supabaseAdmin.from("watches")
            .update({ notified_at: null })
            .eq("id", w.id).eq("last_status", true).eq("notified_at", claimedAt);
          if (error) console.error(`[poll] failed to release delivery claim for watch ${w.id}: ${error.message}`);
        }
      }
    } else if (!isOpenNow && w.last_status) {
      closingCandidates.push(w);
    }
  }

  await forEachConcurrent([...termsToCheck.values()], async term => {
    let openSet: Set<string>;
    try { openSet = await fetchOpenIndexes(term); }
    catch (err) { termErrors.push(`${termLabel(term)}: ${err instanceof Error ? err.message : String(err)}`); return; }
    const detectedAt = performance.now();
    await forEachConcurrent(watches.filter(w => w.term_year === term.year && w.term_code === term.code), w => processWatch(w, openSet, detectedAt), 16);
  }, 4);

  // Serverless instances may be new on every invocation. Confirm closures
  // within this request rather than relying on memory surviving cold starts.
  // Send all opening alerts first, so this delay never delays those pushes.
  if (closingCandidates.length > 0) {
    await new Promise(resolve => setTimeout(resolve, 6_000));
    const confirmationFeeds = new Map<string, Set<string>>();
    const closingTerms = new Map<string, Term>();
    for (const w of closingCandidates) closingTerms.set(termKey({ year: w.term_year, code: w.term_code }), { year: w.term_year, code: w.term_code });
    await Promise.all([...closingTerms.values()].map(async term => {
      try {
        confirmationFeeds.set(termKey(term), await fetchOpenIndexes(term));
      } catch (err) {
        termErrors.push(`${termLabel(term)} closure confirmation: ${err instanceof Error ? err.message : String(err)}`);
      }
    }));
    for (const w of closingCandidates) {
      const confirmed = confirmationFeeds.get(termKey({ year: w.term_year, code: w.term_code }));
      if (!confirmed || confirmed.has(w.index_number)) continue;
      let closing = supabaseAdmin.from("watches").update({ last_status: false, notified_at: null })
        .eq("id", w.id).eq("device_id", w.device_id).eq("last_status", true);
      closing = w.notified_at === null ? closing.is("notified_at", null) : closing.eq("notified_at", w.notified_at);
      const { data: closed, error } = await closing.select("id");
      if (error) console.error(`[poll] failed to confirm closure for watch ${w.id}: ${error.message}`);
      else closedAgain += closed?.length ?? 0;
    }
  }

  res.status(200).json({ opened, closedAgain, checked: watches.length, termErrors });
}
