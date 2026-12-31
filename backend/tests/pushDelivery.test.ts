import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import webpush from "web-push";
import { Agent } from "node:https";
import { PushRetryState } from "../../web/server/pushRetry.js";
import { CloseConfirmationState } from "../../web/server/closeConfirmation.js";
import { pollDelay, retryAfterDelay } from "../lib/pollTiming.js";
import { AlertTiming } from "../../web/server/alertTiming.js";
import { SectionLabelCache, type SectionLabelKey } from "../lib/sectionLabels.js";
import { DeliveryPool } from "../lib/deliveryPool.js";
import { forEachConcurrent } from "../../web/server/concurrent.js";
import { readWatchPages } from "../../web/server/watchPages.js";
import { WatchMirror } from "../lib/watchMirror.js";
import { SemesterPoller } from "../lib/semesterPoller.js";

// All traffic is intercepted. These tests never read .env or send real pushes.
process.env.SUPABASE_URL = "https://example.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
process.env.POLL_SECRET = "test-secret";
const keys = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = keys.publicKey;
process.env.VAPID_PRIVATE_KEY = keys.privateKey;
process.env.VAPID_SUBJECT = "mailto:test@example.test";

let clock = Date.now();
Date.now = () => clock;
type Watch = { id: string; device_id: string; term_year: number; term_code: number; index_number: string; last_status: boolean; notified_at: string | null };
let watches: Watch[] = [];
let subscriptions = new Set<string>();
let subscriptionOverrides = new Map<string, { endpoint: string; p256dh: string; auth: string; app_origin?: string | null }>();
let open = new Set<string>();
let failOnce = new Set<string>();
let expired = new Set<string>();
let sends: string[] = [];
let onConfirmationWait: (() => void) | undefined;
let beforeClose: (() => void) | undefined;
let holdPush: { device: string | string[]; gate: Promise<void> } | undefined;
let holdTerm: { code: number; gate: Promise<void> } | undefined;
let holdClaim: (() => Promise<void>) | undefined;
let onSend: ((device: string) => void) | undefined;
let onLookup: ((kind: string) => void) | undefined;
let holdWatches: Promise<void> | undefined;
let onFeed: ((term: number) => void) | undefined;
let failWatchRead = false;
let failSubscriptionReads = false;
let failFeed = false;
let feedRetryAfter: string | undefined;
let delays = { label: 0, claim: 0, subscription: 0, push: 0 };
let listingTitles: Record<string, string> = {};
let watchDelayMs = 0;

// Advance the confirmation window without waiting in wall-clock time.
// Other timers (including library timers) retain their real behavior.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  if (ms !== 6_000) return realSetTimeout(callback, ms, ...args);
  clock += 6_000;
  onConfirmationWait?.();
  return realSetTimeout(callback, 0, ...args);
}) as typeof setTimeout;

function matches(row: Watch | { device_id: string }, url: URL): boolean {
  return [...url.searchParams].every(([key, value]) => {
    if (!["id", "device_id", "last_status", "notified_at", "endpoint", "p256dh", "auth"].includes(key)) return true;
    const actual = (row as unknown as Record<string, unknown>)[key];
    if (value.startsWith("in.(")) return value.slice(4,-1).split(",").map(item=>item.replaceAll('"','')).includes(String(actual));
    if (value.startsWith("gt.")) return String(actual) > value.slice(3);
    return value === "is.null" ? actual === null : String(actual) === value.slice(3);
  });
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  if (url.hostname === "classes.rutgers.edu") {
    onFeed?.(Number(url.searchParams.get("term")));
    if (holdTerm?.code === Number(url.searchParams.get("term"))) await holdTerm.gate;
    if (failFeed) return new Response("Unavailable", { status: feedRetryAfter ? 429 : 503, headers: feedRetryAfter ? { "retry-after": feedRetryAfter } : undefined });
    return json([...open]);
  }
  assert.equal(url.hostname, "example.test", "No real network requests allowed");
  const table = url.pathname.split("/").at(-1);
  const method = options.method ?? "GET";
  if (table === "watches" && method === "GET") {
    if (watchDelayMs) await new Promise(resolve=>realSetTimeout(resolve,watchDelayMs));
    await holdWatches;
    const rows = watches.filter(w => matches(w, url)).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return failWatchRead ? new Response(JSON.stringify({ message: "Unavailable" }), { status: 503 }) : json(rows.slice(0, Number(url.searchParams.get("limit") ?? 1000)));
  }
  if (table === "watches" && method === "PATCH") {
    if (delays.claim) await new Promise(resolve => realSetTimeout(resolve, delays.claim));
    if (holdClaim) await holdClaim();
    const update = JSON.parse(String(options.body));
    if (update.last_status === false) beforeClose?.();
    const matched = watches.filter(w => matches(w, url));
    for (const row of matched) Object.assign(row, update);
    return url.searchParams.has("select") ? json(matched.map(w => ({ id: w.id }))) : new Response(null, { status: 204 });
  }
  if (table === "push_subscriptions") {
    onLookup?.("subscription");
    if (method === "GET" && failSubscriptionReads) return new Response(JSON.stringify({ message: "Subscription lookup unavailable" }), { status: 400 });
    if (delays.subscription) await new Promise(resolve => realSetTimeout(resolve, delays.subscription));
    const rows = [...subscriptions].map(d => ({ device_id: d, endpoint: `https://push.example.test/${d}`, p256dh: "test", auth: "test", app_origin: "https://ruab-sniper.vercel.app", ...subscriptionOverrides.get(d) })).filter(row => matches(row, url));
    if (method === "DELETE") {
      rows.forEach(row => subscriptions.delete(row.device_id));
      return url.searchParams.has("select") ? json(rows.map(row => ({ device_id: row.device_id }))) : new Response(null, { status: 204 });
    }
    return json(rows);
  }
  if (table === "sections") {
    onLookup?.("label");
    if (delays.label) await new Promise(resolve => realSetTimeout(resolve, delays.label));
    const filter = url.searchParams.get("index_number") ?? "eq.13913";
    const indexes = filter.startsWith("in.(") ? filter.slice(4, -1).split(",").map(index => index.replaceAll('"', "")) : [filter.slice(3)];
    return json(indexes.map(index => ({ index_number: index, section_number: "04", courses: { subject_code: "160", course_number: "307", title: "ORGANIC CHEMISTRY",
      section_listings: Object.fromEntries(Object.entries(listingTitles).map(([index, title]) => [index, { title }])) } })));
  }
  throw new Error(`Unhandled test request: ${method} ${table}`);
};

// Both installed copies of web-push must be intercepted for the two runtimes.
async function fakeSend(subscription: webpush.PushSubscription, payload?: string | Buffer | null, options?: webpush.RequestOptions) {
  const device = new URL(subscription.endpoint).pathname.slice(1);
  const message = JSON.parse(String(payload));
  const origin = subscriptionOverrides.get(device)?.app_origin === null ? null : (subscriptionOverrides.get(device)?.app_origin ?? "https://ruab-sniper.vercel.app");
  if (origin) {
    assert.equal(message.web_push, 8030); assert.equal(message.mutable, false);
    assert.equal(message.notification.title, message.title); assert.equal(message.notification.body, message.body);
    assert.equal(message.notification.navigate, origin + message.url);
    assert.equal(new URL(message.notification.icon).origin, origin);
  } else { assert.equal(message.web_push, undefined); assert.equal(message.notification, undefined); }
  const destination = new URL(message.url, "https://example.test");
  assert.equal(destination.pathname, "/register");
  // One device can have multiple watches. Validate the index being alerted,
  // including a shared opening on the last of 40 watches per device.
  const expected = device.startsWith("heavy-") ? "99999" : watches.find(w => w.device_id === device)?.index_number;
  assert.equal(destination.searchParams.get("index"), expected);
  assert.equal(destination.searchParams.get("year"), "2027");
  assert.equal(destination.searchParams.get("code"), String(watches.find(w => w.device_id === device)?.term_code));
  assert.equal(options?.urgency, "high");
  assert.equal(options?.timeout, 10_000);
  assert.ok(options.agent instanceof Agent);
  assert.equal(options.agent.options.rejectUnauthorized, true);
  assert.equal(options.agent.options.timeout, 90_000);
  sends.push(device);
  onSend?.(device);
  if (holdPush && [holdPush.device].flat().includes(device)) await holdPush.gate;
  if (expired.has(device)) throw Object.assign(new Error("Expired"), { statusCode: 410 });
  if (failOnce.delete(device)) throw Object.assign(new Error("Unavailable"), { statusCode: 503 });
  if (delays.push) await new Promise(resolve => realSetTimeout(resolve, delays.push));
  return { statusCode: 201, headers: {}, body: "" };
}
webpush.sendNotification = fakeSend;
const webPushCopy = createRequire(new URL("../../web/package.json", import.meta.url))("web-push") as typeof webpush;
webPushCopy.sendNotification = fakeSend;
const { pollOnce, createWorkerLabelCache, loadWatches } = await import("../lib/pollOnce.js");
const { default: pollApi } = await import("../../web/api/poll.js");
const { fetchOpenIndexes } = await import("../lib/soc.js");

test("independent feeds deliver a second healthy opening while another semester is still stalled, with no extra watch downloads", async () => {
  setup("independent-feed", 2); watches[1].term_code = 9;
  let release!: () => void;
  holdTerm = { code: 9, gate: new Promise<void>(resolve => { release = resolve; }) };
  const pool = new DeliveryPool();
  const requests = new Map<number, number>(); let watchReads = 0;
  onFeed = code => requests.set(code, (requests.get(code) ?? 0) + 1);
  const log = console.log; console.log = () => {};
  let secondSent!: () => void;
  const ready = new Promise<void>(resolve => { secondSent = resolve; });
  onSend = device => {
    if (device === "independent-new") secondSent();
    else if (device === watches[0].device_id) {
      const added = { ...watches[0], id: "independent-new", device_id: "independent-new", index_number: "15561", last_status: false, notified_at: null };
      watches.push(added); subscriptions.add(added.device_id); open.add(added.index_number);
    }
  };
  const poller = new SemesterPoller((term, signal) => fetchOpenIndexes(term, "NB", signal), async (term, openSet, feedMs) => {
    await pollOnce({ suppliedFeed: { term, openSet, feedMs }, warmLabels: false, deliveryPool: pool,
      watchHints: watches.map(w => ({ ...w })),
      watchSource: { read: async () => watches.map(w => ({ ...w })), put: () => {}, invalidate: () => {} },
    });
  }, error => assert.fail(String(error)));
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    if (String(input).includes("/watches?") && (!options?.method || options.method === "GET")) watchReads++;
    return originalFetch(input, options);
  };
  let timeout: ReturnType<typeof realSetTimeout> | undefined;
  try {
    poller.reconcile([{ year: 2027, code: 1 }, { year: 2027, code: 9 }]);
    await Promise.race([ready, new Promise((_, reject) => { timeout = realSetTimeout(() => reject(Error("Healthy semester stalled")), 2000); })]);
    assert.deepEqual(sends, [watches[0].device_id, "independent-new"]);
    assert.equal(requests.get(9), 1); assert.ok(requests.get(1)! >= 2);
    assert.equal(watchReads, 0, "Shared snapshots do not add database reads per semester");
    assert.equal(poller.errors, 0);
  } finally {
    clearTimeout(timeout); const closing = poller.close(); release(); await closing; await pool.idle();
    globalThis.fetch = originalFetch; console.log = log;
  }
});

test("supplied semester feed cannot notify another semester or fetch a second seat feed", async () => {
  setup("supplied-term", 2); watches[1].term_code = 9;
  let feeds = 0; onFeed = () => { feeds++; };
  const result = await pollOnce({ suppliedFeed: { term: { year: 2027, code: 1 }, openSet: new Set(open), feedMs: 101 } });
  assert.equal(feeds, 0); assert.deepEqual(sends, [watches[0].device_id]);
  assert.equal(result.termsChecked.length, 1); assert.equal(result.termsChecked[0].feedMs, 101);
});

async function run(mode: "worker" | "fallback") {
  if (mode === "worker") return pollOnce();
  let status = 0;
  let body: unknown;
  const response = { status(code: number) { status = code; return { json(value: unknown) { body = value; } }; } };
  await pollApi({ query: { secret: "test-secret" } }, response);
  assert.equal(status, 200, JSON.stringify(body));
  return body;
}

test("the backup credential only authorizes POST with standby enabled", async t => {
  setup("backup-auth");
  const previousStandby = process.env.POLL_STANDBY;
  const previousBackup = process.env.POLL_BACKUP_SECRET;
  t.after(() => {
    if (previousStandby === undefined) delete process.env.POLL_STANDBY;
    else process.env.POLL_STANDBY = previousStandby;
    if (previousBackup === undefined) delete process.env.POLL_BACKUP_SECRET;
    else process.env.POLL_BACKUP_SECRET = previousBackup;
  });
  process.env.POLL_STANDBY = "true";
  process.env.POLL_BACKUP_SECRET = "test-backup-secret";
  let primaryReady = true;
  const fetch = globalThis.fetch;
  const requests = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (new URL(url).pathname.endsWith("/rpc/poll_primary_ready")) {
      assert.deepEqual(JSON.parse(String(options.body)), { renew: false });
      return Response.json(primaryReady);
    }
    return fetch(url, options);
  });
  const backup = { method: "POST", query: {}, headers: { authorization: "Bearer test-backup-secret" } };
  async function invoke(req: Parameters<typeof pollApi>[0]) {
    let response: { status: number; body: unknown } | undefined;
    await pollApi(req, { status: status => ({ json: body => { response = { status, body }; } }) });
    return response;
  }
  const denied = { status: 401, body: { error: "Unauthorized" } };
  assert.deepEqual(await invoke({ ...backup, method: "GET" }), denied);
  assert.deepEqual(await invoke({ method: "POST", query: { secret: "test-backup-secret" } }), denied);
  process.env.POLL_STANDBY = "false";
  assert.deepEqual(await invoke(backup), denied);
  assert.equal(requests.mock.calls.length, 0);

  process.env.POLL_STANDBY = "true";
  const healthy = { status: 200, body: { standby: true, checked: 0 } };
  assert.deepEqual(await invoke(backup), healthy);
  assert.deepEqual(await invoke({ query: { secret: "test-secret" } }), healthy);
  assert.equal(requests.mock.calls.length, 2);
  assert.deepEqual(sends, []);

  primaryReady = false;
  assert.equal((await invoke(backup))?.status, 200);
  assert.deepEqual(sends, [watches[0].device_id]);
});

test("load: 500 devices with 5,000 watches are all checked using one shared semester feed", async () => {
  for (const mode of ["worker", "fallback"] as const) {
    setup(`load-${mode}`, 5000);
    watches.forEach((watch, i) => { watch.device_id = `person-${Math.floor(i / 10)}`; });
    open.clear();
    let feeds = 0; onFeed = () => { feeds++; };
    const result = await run(mode) as { checked: number };
    assert.equal(result.checked, 5000);
    assert.equal(feeds, 1);
    assert.equal(sends.length, 0);
  }
});

test("live watch inserts dispatch next cycle without an additional full watch download",async()=>{
  setup('mirror-add');open.clear();let reads=0;
  const mirror=new WatchMirror(async()=>{reads++;return loadWatches();});mirror.setConnected(true);
  await pollOnce({watchSource:mirror});
  const added={...watches[0],id:'mirror-new',device_id:'mirror-new',index_number:'15561'};
  watches.push(added);subscriptions.add(added.device_id);open.add(added.index_number);mirror.put(added);
  await pollOnce({watchSource:mirror});assert.deepEqual(sends,['mirror-new']);assert.equal(reads,1);
  await pollOnce({watchSource:mirror});assert.equal(sends.length,1,'Local claim patches prevent repeated candidate work');
});

test("a missed delete event still cannot pass the database claim and triggers immediate reconciliation",async()=>{
  setup('mirror-delete');let reads=0;
  const mirror=new WatchMirror(async()=>{reads++;return loadWatches();});mirror.setConnected(true);await mirror.read();
  watches=[];await pollOnce({watchSource:mirror});assert.equal(sends.length,0);
  assert.equal((await mirror.read()).length,0);assert.equal(reads,2);
});

test("mirrored state preserves closure, reopening, retries and fallback duplicate protection",async()=>{
  setup('mirror-lifecycle');const mirror=new WatchMirror(loadWatches,()=>clock);mirror.setConnected(true);failOnce.add(watches[0].device_id);
  await pollOnce({watchSource:mirror});assert.equal((await mirror.read())[0].notified_at,null);
  clock+=5001;await Promise.all([pollOnce({watchSource:mirror}),run('fallback')]);assert.equal(sends.length,2);
  open.clear();await pollOnce({watchSource:mirror});clock+=6001;await pollOnce({watchSource:mirror});
  assert.equal((await mirror.read())[0].last_status,false);
  open.add('13913');await pollOnce({watchSource:mirror});assert.equal(sends.length,3);
});

test("load: stalled deliveries do not hold the next seat check or start duplicate work", async () => {
  setup("load-stalled", 100);
  const pool = new DeliveryPool(32);
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  holdPush = { device: watches.map(w => w.device_id), gate: new Promise<void>(resolve => { release = resolve; }) };
  onSend = () => { if (sends.length === 32) started(); };
  let feeds = 0; onFeed = () => { feeds++; };
  const log = console.log; console.log = () => {};
  try {
    await pollOnce({ deliveryPool: pool });
    await Promise.race([ready, new Promise((_, reject) => realSetTimeout(() => reject(Error("Deliveries never started")), 2000))]);
    assert.equal(pool.active, 32);
    await pollOnce({ deliveryPool: pool });
    assert.equal(feeds, 2, "Detection continues while all 32 pushes are stalled");
    assert.equal(sends.length, 32, "No duplicate or unbounded work is started");
    assert.equal(watches.filter(w => w.last_status).length, 32, "Overflow watches remain unclaimed for a fresh check");
  } finally { release(); await pool.idle(); console.log = log; }
});

test("load: a shared opening for 300 devices drains in bounded batches without missed or duplicate alerts", async () => {
  setup("load-300", 300); watches.forEach(w => { w.index_number = "13913"; });
  const pool = new DeliveryPool(32);
  let peak = 0, cycles = 0;
  const log = console.log; console.log = () => {};
  const began = performance.now();
  try {
    while (sends.length < 300 && cycles < 20) {
      cycles++;
      await pollOnce({ deliveryPool: pool }); peak = Math.max(peak, pool.active);
      await pool.idle();
    }
    assert.equal(sends.length, 300); assert.equal(new Set(sends).size, 300);
    assert.ok(peak <= 32); assert.equal(pool.failures, 0);
    console.log = log;
    console.log(`[simulated-load] ${JSON.stringify({ devices: 300, sharedSection: true, sends: sends.length, cycles, peak, elapsedMs: Math.round(performance.now() - began), network: "mocked; not a real capacity or phone-latency measurement" })}`);
  } finally { await pool.idle(); console.log = log; }
});

test("twenty friends receive opening attempts together with one fresh recipient batch even when eight phones stall", async () => {
  setup("friends-burst", 20);
  watches.forEach(w => { w.index_number = "13913"; });
  const pool = new DeliveryPool();
  let release!: () => void, ready!: () => void, lookups = 0;
  holdPush = { device: watches.slice(0, 8).map(w => w.device_id), gate: new Promise(resolve => { release = resolve; }) };
  const started = new Promise<void>(resolve => { ready = resolve; });
  onSend = () => { if (sends.length === 20) ready(); };
  onLookup = kind => { if (kind === "subscription") lookups++; };
  try {
    await pollOnce({ deliveryPool: pool });
    await Promise.race([started, new Promise((_, reject) => realSetTimeout(() => reject(Error("Healthy friends waited behind stalled phones")), 1000))]);
    assert.equal(lookups, 1);
    assert.equal(new Set(sends).size, 20);
  } finally { release(); await pool.idle(); }
  await pollOnce({ deliveryPool: pool }); await pool.idle();
  assert.equal(sends.length, 20); assert.equal(pool.failures, 0);
});

test("worker checks 5,000 snipes across 125 devices and delivers one shared opening per affected device", async () => {
  setup("many-watches", 5000);
  open.clear();
  watches.forEach((w, i) => {
    w.device_id = "heavy-" + Math.floor(i / 40);
    subscriptions.add(w.device_id);
    if (i % 40 === 39 && i < 800) w.index_number = "99999";
  });
  open.add("99999");
  const pool = new DeliveryPool();
  const runCycle = () => pollOnce({ suppliedFeed: {term:{year:2027,code:1},openSet:open,feedMs:30},
    watchHints:watches.map(w => ({...w})), deliveryPool:pool,
    watchSource:{read:async()=>watches.map(w => ({...w})),put:()=>{},invalidate:()=>{}} });
  assert.equal((await runCycle()).checked,5000);
  await pool.idle();
  await runCycle();
  await pool.idle();
  assert.equal(pool.failures,0);
  assert.equal(sends.length,20);
  assert.equal(new Set(sends).size,20);
});

test("new openings take slots before a large set of confirmed closure updates", async () => {
  setup("opening-priority", 120);
  const stamp = new Date(clock).toISOString();
  for (const w of watches.slice(0, 100)) { w.last_status = true; w.notified_at = stamp; }
  open.clear(); await pollOnce(); clock += 6_001;
  open = new Set(watches.slice(100).map(w => w.index_number));
  const pool = new DeliveryPool(), scheduled: string[] = [];
  const start = pool.tryStart.bind(pool);
  pool.tryStart = (id, work) => { const accepted = start(id, work); if (accepted) scheduled.push(id); return accepted; };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  holdClaim = () => gate;
  try {
    await pollOnce({ deliveryPool: pool });
    assert.deepEqual(scheduled.slice(0, 20), watches.slice(100).map(w => w.id));
    assert.equal(pool.active, 32, "Priority never removes the concurrency bound");
  } finally { release(); await pool.idle(); holdClaim = undefined; }
  assert.equal(sends.length, 20);
});

test("failed concurrent tasks do not skip the remaining recipients", async () => {
  const attempted: number[] = [];
  await assert.rejects(forEachConcurrent(Array.from({length:100},(_,i)=>i),async i=>{ attempted.push(i); if(i<16) throw Error("Failed recipient"); },16));
  assert.equal(new Set(attempted).size, 100);
  let errors=0; const pool = new DeliveryPool(2, () => { errors++; });
  pool.tryStart("bad",async()=>{throw Error("Failed delivery");}); await pool.idle();
  assert.equal(errors,1); assert.equal(pool.active,0);
  assert.equal(pool.tryStart("good",async()=>{}),true); await pool.idle();
});

test("overflow recipients are rechecked against fresh seats rather than sent stale queued alerts", async () => {
  setup("load-fresh-overflow",64);
  const pool = new DeliveryPool(32);
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  holdPush = {device:watches.map(w=>w.device_id),gate:new Promise<void>(resolve=>{release=resolve;})};
  onSend=()=>{if(sends.length===32)started();};
  const log=console.log;console.log=()=>{};
  try{
    await pollOnce({deliveryPool:pool});await ready;
    open.clear();release();await pool.idle();
    await pollOnce({deliveryPool:pool});await pool.idle();
    assert.equal(sends.length,32,"No alert for the remaining 32 once the seat has closed");
  }finally{release();await pool.idle();console.log=log;}
});

test("removing a watch before a background claim finishes prevents delivery",async()=>{
  setup("load-remove"); const pool=new DeliveryPool();
  let release!:()=>void,entered!:()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  holdClaim=async()=>{entered();await gate;};
  const log=console.log;console.log=()=>{};
  try{
    await pollOnce({deliveryPool:pool});await ready;
    watches=[];release();await pool.idle();assert.equal(sends.length,0);
  }finally{release();await pool.idle();console.log=log;}
});

test("a failed watch page rejects the whole read; keysets survive removals before the cursor",async()=>{
  const data=Array.from({length:1100},(_,i)=>({id:String(i).padStart(5,'0')}));
  const seen=await readWatchPages(async(after,limit)=>{
    if(after)data.splice(0,10);
    return data.filter(row=>!after||row.id>after).slice(0,limit);
  });
  assert.equal(seen.length,1100);assert.equal(new Set(seen.map(row=>row.id)).size,1100);
  await assert.rejects(readWatchPages(async(after,limit)=>{
    if(after)throw Error("Read failed");return data.slice(0,limit);
  }),/Read failed/);
});

function setup(prefix: string, count = 1) {
  watches = Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, device_id: `${prefix}-${i}`, term_year: 2027, term_code: 1, index_number: String(13913 + i), last_status: false, notified_at: null }));
  subscriptions = new Set(watches.map(w => w.device_id));
  subscriptionOverrides = new Map();
  open = new Set(watches.map(w => w.index_number));
  failOnce = new Set(); expired = new Set(); sends = [];
  onConfirmationWait = undefined; beforeClose = undefined;
  holdPush = undefined; holdTerm = undefined; holdClaim = undefined; onSend = undefined; onLookup = undefined;
  holdWatches = undefined; onFeed = undefined;
  failWatchRead = false; failSubscriptionReads = false; failFeed = false;
  feedRetryAfter = undefined;
  delays = { label: 0, claim: 0, subscription: 0, push: 0 }; listingTitles = {};
  watchDelayMs = 0;
}

test("early subscription reads overlap watch reads and measurably shorten dispatch",async()=>{
  setup('early-warm');const cache=createWorkerLabelCache();cache.warm([{year:2027,code:1,index:'13913'}]);await cache.idle();
  const elapsed:{baseline:number[];early:number[]}={baseline:[],early:[]};
  const log=console.log;console.log=()=>{};
  try{
    for(let i=0;i<3;i++)for(const mode of ['baseline','early'] as const){
      setup(`early-compare-${mode}-${i}`);watchDelayMs=120;
      delays={label:0,subscription:200,claim:70,push:30};
      const before=performance.now();
      await pollOnce({labelCache:cache,prefetchTerms:[{year:2027,code:1}],...(mode==='early'?{watchHints:watches.map(w=>({...w}))}:{})});
      elapsed[mode].push(performance.now()-before);assert.equal(sends.length,1);
    }
    const median=(samples:number[])=>[...samples].sort((a,b)=>a-b)[1];
    assert.ok(median(elapsed.baseline)-median(elapsed.early)>60,'Early read removes the overlapping watch-list wait');
    console.log=log;console.log(`[subscription-comparison] ${JSON.stringify({controlledDelaysMs:{watch:120,subscription:200,claim:70,push:30},baselineMedianMs:Math.round(median(elapsed.baseline)),earlyMedianMs:Math.round(median(elapsed.early)),phoneMeasured:false})}`);
  }finally{console.log=log;}
});

test("a verified early opening can dispatch before the broad watch-list read returns",async()=>{
  setup('early-dispatch');const hints=watches.map(w=>({...w}));const pool=new DeliveryPool();
  let release!:()=>void,dispatched!:()=>void;
  holdWatches=new Promise<void>(resolve=>{release=resolve;});
  const sent=new Promise<void>(resolve=>{dispatched=resolve;});onSend=()=>{dispatched();};
  const log=console.log;console.log=()=>{};
  const running=pollOnce({watchHints:hints,prefetchTerms:[{year:2027,code:1}],deliveryPool:pool});
  try{
    await Promise.race([sent,new Promise((_,reject)=>realSetTimeout(()=>reject(Error('Dispatch waited for the watch list')),1000))]);
    assert.equal(sends.length,1);
  }finally{release();await running;await pool.idle();console.log=log;}
  assert.equal(sends.length,1,'The normal watch scan cannot send a duplicate after early delivery');
});

test("a supplied semester only dispatches matching watches across a large shared snapshot", async () => {
  setup("mixed-feed", 5000);
  for (const row of watches) row.term_code = 9;
  const target = watches[watches.length - 1];
  target.term_code = 1;
  watches[0].index_number = target.index_number;
  const pool = new DeliveryPool();
  const watchPositions = new Map(watches.map((row,i) => [row.id,i]));
  const check = (code: number) => pollOnce({
    suppliedFeed: { term: { year: 2027, code }, openSet: new Set([target.index_number]), feedMs: 1 },
    watchPositions, watchHints: watches, deliveryPool: pool,
    watchSource: { read: async () => watches.slice(), put() {}, invalidate() {} },
  });
  assert.deepEqual((await check(7)).termsChecked, []);
  const result = await check(1);
  await pool.idle();
  assert.equal(result.termsChecked.length, 1);
  assert.deepEqual(sends, [target.device_id]);
});

test("early-dispatch claims still reject removed watches and race safely with fallback",async()=>{
  setup('early-claim-removed');const hints=watches.map(w=>({...w}));watches=[];const pool=new DeliveryPool();
  await pollOnce({watchHints:hints,prefetchTerms:[{year:2027,code:1}],deliveryPool:pool});await pool.idle();assert.equal(sends.length,0);
  setup('early-race');
  await Promise.all([pollOnce({watchHints:watches.map(w=>({...w})),prefetchTerms:[{year:2027,code:1}],deliveryPool:pool}),run('fallback')]);
  await pool.idle();assert.equal(sends.length,1);
});

test("subscription hints cannot authorize a removed watch, and newly added devices use a fresh lookup",async()=>{
  setup('early-removed');const hints=watches.map(w=>({...w}));watches=[];
  let lookups=0;onLookup=kind=>{if(kind==='subscription')lookups++;};
  await pollOnce({watchHints:hints,prefetchTerms:[{year:2027,code:1}]});
  assert.equal(sends.length,0);assert.equal(lookups,1);
  setup('early-new');
  await pollOnce({watchHints:hints,prefetchTerms:[{year:2027,code:1}]});assert.equal(sends.length,1);
});

test("no subscription preflight for closed seats or an already-full delivery pool",async()=>{
  setup('early-closed');let lookups=0;onLookup=kind=>{if(kind==='subscription')lookups++;};
  const hints=watches.map(w=>({...w}));open.clear();
  await pollOnce({watchHints:hints,prefetchTerms:[{year:2027,code:1}]});assert.equal(lookups,0);
  setup('early-full');lookups=0;onLookup=kind=>{if(kind==='subscription')lookups++;};
  const pool=new DeliveryPool(1);let release!:()=>void;
  pool.tryStart('occupied',()=>new Promise(resolve=>{release=resolve;}));
  try{await pollOnce({watchHints:watches.map(w=>({...w})),prefetchTerms:[{year:2027,code:1}],deliveryPool:pool});assert.equal(lookups,0);}
  finally{release();await pool.idle();}
});

test("fresh recipient batches are not reused across cycles and share one lookup for a shared opening",async()=>{
  setup('early-batch',20);watches.forEach(w=>{w.index_number='13913';});
  let reads=0;onLookup=kind=>{if(kind==='subscription')reads++;};
  await pollOnce({watchHints:watches.map(w=>({...w})),prefetchTerms:[{year:2027,code:1}]});assert.equal(reads,1);assert.equal(sends.length,20);
  watches.forEach(w=>{w.last_status=false;w.notified_at=null;});subscriptions.clear();
  await pollOnce({watchHints:watches.map(w=>({...w})),prefetchTerms:[{year:2027,code:1}]});assert.equal(reads,2);assert.equal(sends.length,20,'Unsubscribed devices are not sent stale subscriptions');
});

async function closeSustained(mode: "worker" | "fallback") {
  await run(mode);
  if (mode === "worker") { clock += 6_000; await run(mode); }
}

for (const mode of ["worker", "fallback"] as const) {
  test(`${mode}: alert timings distinguish processing from push acceptance without collecting phone or subscription details`, async () => {
    setup(`${mode}-timing`);
    const originalLog = console.log;
    const records: string[] = [];
    console.log = (...args: unknown[]) => { records.push(args.map(String).join(" ")); };
    try { await run(mode); } finally { console.log = originalLog; }
    const line = records.find(line => line.startsWith("[alert-timing] "))!;
    assert.ok(line);
    const timing = JSON.parse(line.slice("[alert-timing] ".length));
    assert.equal(timing.outcome, "accepted");
    assert.equal(timing.runtime, mode);
    assert.equal(timing.index, "13913");
    for (const key of ["claim", "label", "subscription", "push"]) assert.ok(Number.isFinite(timing.stagesMs[key]) && timing.stagesMs[key] >= 0);
    assert.ok(timing.totalMs >= 0); assert.ok(timing.queueMs >= 0);
    assert.doesNotMatch(line, /endpoint|p256dh|device_id|phoneMs|delivered/);
  });

  test(`${mode}: eight slow recipients do not block the next opening alert`, async () => {
    setup(`${mode}-burst`, 9);
    let release!: () => void, ready!: () => void;
    holdPush = { device: watches.slice(0, 8).map(watch => watch.device_id), gate: new Promise<void>(resolve => { release = resolve; }) };
    const ninthSent = new Promise<void>(resolve => { ready = resolve; });
    onSend = device => { if (device === watches[8].device_id) ready(); };
    const running = run(mode);
    try {
      await Promise.race([ninthSent, new Promise((_, reject) => realSetTimeout(() => reject(new Error("The ninth recipient waited behind eight slow deliveries")), 1000))]);
      assert.equal(sends.length, 9);
    } finally { release(); await running; }
  });

  test(`${mode}: a shared opening makes one label read, keeps subscriptions fresh, and refreshes labels next cycle`, async () => {
    setup(`${mode}-shared-opening`, 16);
    watches.forEach(watch => { watch.index_number = "13913"; });
    let labels = 0, subscriptionReads = 0;
    onLookup = kind => { if (kind === "label") labels++; else subscriptionReads++; };
    await run(mode);
    assert.equal(labels, 1, "Sixteen devices watching one section share one course-label request");
    assert.equal(subscriptionReads, 1, "One fresh batch covers all sixteen devices without caching across cycles");
    assert.equal(new Set(sends).size, 16);
    watches.forEach(watch => { watch.last_status = false; watch.notified_at = null; });
    await run(mode);
    assert.equal(labels, 2, "The next cycle cannot reuse stale label data");
    assert.equal(sends.length, 32);
  });

  test(`${mode}: label lookups for the same index in different semesters stay separate`, async () => {
    setup(`${mode}-label-terms`, 2);
    watches[1].index_number = watches[0].index_number;
    watches[1].term_code = 9;
    let labels = 0; onLookup = kind => { if (kind === "label") labels++; };
    await run(mode);
    assert.equal(labels, 2);
    assert.equal(sends.length, 2);
  });

  test(`${mode}: a slow push recipient cannot delay another opening`, async () => {
    setup(`${mode}-parallel`, 2);
    let release!: () => void, second!: () => void;
    holdPush = { device: watches[0].device_id, gate: new Promise<void>(resolve => { release = resolve; }) };
    const secondSent = new Promise<void>(resolve => { second = resolve; });
    onSend = device => { if (device === watches[1].device_id) second(); };
    const running = run(mode);
    try {
      await Promise.race([secondSent, new Promise((_, reject) => realSetTimeout(() => reject(new Error("Second alert waited behind the first")), 1000))]);
      assert.equal(sends.length, 2);
    } finally { release(); await running; }
  });

  test(`${mode}: a slow semester feed cannot delay an alert for another semester`, async () => {
    setup(`${mode}-terms`, 2); watches[1].term_code = 9;
    let release!: () => void, first!: () => void;
    holdTerm = { code: 9, gate: new Promise<void>(resolve => { release = resolve; }) };
    const firstSent = new Promise<void>(resolve => { first = resolve; });
    onSend = device => { if (device === watches[0].device_id) first(); };
    const running = run(mode);
    try {
      await Promise.race([firstSent, new Promise((_, reject) => realSetTimeout(() => reject(new Error("Fast semester waited for slow feed")), 1000))]);
      assert.deepEqual(sends, [watches[0].device_id]);
    } finally { release(); await running; }
  });

  test(`${mode}: label and subscription lookups overlap the claim, but sending waits for the claim`, async () => {
    setup(`${mode}-lookups`);
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const lookedUp = new Promise<void>(resolve => { ready = resolve; });
    const seen = new Set<string>();
    holdClaim = () => gate;
    onLookup = kind => { seen.add(kind); if (seen.size === 2) ready(); };
    const running = run(mode);
    try {
      await Promise.race([lookedUp, new Promise((_, reject) => realSetTimeout(() => reject(new Error("Lookups waited for claim")), 1000))]);
      assert.equal(sends.length, 0, "Never notify without the atomic claim");
    } finally { release(); await running; }
    assert.equal(sends.length, 1);
  });

  test(`${mode}: failed push stays open, retries once after backoff, and other devices still receive alerts`, async () => {
    setup(`${mode}-retry`, 2);
    const device = watches[0].device_id;
    failOnce.add(device);
    await run(mode);
    assert.equal(watches[0].last_status, true);
    assert.equal(watches[0].notified_at, null);
    assert.ok(watches[1].notified_at);
    assert.equal(sends.length, 2);
    await run(mode);
    assert.equal(sends.length, 2, "No immediate hammering after failure");
    clock += 5_001;
    await Promise.all([run(mode), run(mode)]);
    assert.equal(sends.filter(d => d === device).length, 2, "Only one concurrent retry claims delivery");
    assert.equal(sends.filter(d => d !== device).length, 1);
    assert.ok(watches[0].notified_at);
    await run(mode);
    assert.equal(sends.length, 3, "Accepted delivery is not sent again");
  });

  test(`${mode}: closing cancels a pending retry; reopening can notify again`, async () => {
    setup(`${mode}-close`);
    failOnce.add(watches[0].device_id);
    await run(mode);
    open.clear(); clock += 5_001;
    await closeSustained(mode);
    assert.equal(watches[0].last_status, false);
    assert.equal(watches[0].notified_at, null);
    assert.equal(sends.length, 1);
    open.add(watches[0].index_number);
    await run(mode);
    assert.equal(sends.length, 2);
    assert.ok(watches[0].notified_at);
  });

  test(`${mode}: expired subscriptions are removed without repeated pushes`, async () => {
    setup(`${mode}-expired`);
    expired.add(watches[0].device_id);
    await run(mode);
    clock += 120_000;
    await run(mode);
    assert.equal(subscriptions.size, 0);
    assert.equal(sends.length, 1);
  });

  test(`${mode}: a failed recipient batch releases every owned claim and retries all twenty friends`, async () => {
    setup(`${mode}-batch-outage`, 20);
    failSubscriptionReads = true;
    await run(mode);
    assert.equal(sends.length, 0);
    assert.ok(watches.every(w => w.last_status && w.notified_at === null));
    failSubscriptionReads = false; clock += 5_001;
    await run(mode);
    assert.equal(new Set(sends).size, 20);
    assert.ok(watches.every(w => w.notified_at !== null));
  });

  test(`${mode}: an expired in-flight push cannot delete renewed phone credentials or lose the retry`, async () => {
    setup(`${mode}-renewed`);
    const device = watches[0].device_id;
    expired.add(device);
    onSend = () => { subscriptionOverrides.set(device, { endpoint: `https://push.example.test/${device}?renewed=1`, p256dh: "new-key", auth: "new-auth" }); };
    await run(mode);
    assert.equal(subscriptions.has(device), true, "Only the expired credential generation may be removed");
    assert.equal(watches[0].notified_at, null, "The opening remains retryable against the renewed registration");
    expired.clear(); onSend = undefined; clock += 5_001;
    await run(mode);
    assert.equal(sends.length, 2);
    assert.ok(watches[0].notified_at);
  });

  test(`${mode}: adding a watch already open does not send an immediate alert`, async () => {
    setup(`${mode}-already-open`);
    watches[0].last_status = true;
    watches[0].notified_at = new Date(clock).toISOString();
    await run(mode);
    assert.equal(sends.length, 0);
  });

  test(`${mode}: brief closed/open flapping does not repeatedly alert; sustained closure re-arms immediately`, async () => {
    setup(`${mode}-flap`);
    await run(mode);
    for (let i = 0; i < 8; i++) {
      open.clear(); clock += 2_000;
      onConfirmationWait = () => open.add(watches[0].index_number);
      await run(mode);
      open.add(watches[0].index_number); clock += 2_000;
      await run(mode);
    }
    assert.equal(sends.length, 1, "One alert across repeated transient closures");
    onConfirmationWait = undefined;
    open.clear(); await closeSustained(mode);
    assert.equal(watches[0].last_status, false);
    open.add(watches[0].index_number);
    await run(mode);
    assert.equal(sends.length, 2, "The next confirmed reopening alerts without delay");
  });

  test(`${mode}: a stale closure cannot clear a newer opening's delivery claim`, async () => {
    setup(`${mode}-stale-close`);
    await run(mode);
    const newerClaim = "2099-01-01T00:00:00.000Z";
    beforeClose = () => { watches[0].notified_at = newerClaim; };
    open.clear(); await closeSustained(mode);
    assert.equal(watches[0].last_status, true);
    assert.equal(watches[0].notified_at, newerClaim);
    open.add(watches[0].index_number);
    await run(mode);
    assert.equal(sends.length, 1);
  });

  test(`${mode}: a watch paused during a check cannot be re-armed by that stale check`, async () => {
    setup(`${mode}-paused`);
    await run(mode);
    beforeClose = () => { watches[0].device_id = "paused-device"; };
    open.clear(); await closeSustained(mode);
    assert.equal(watches[0].last_status, true);
    assert.ok(watches[0].notified_at);
  });
}

test("worker and fallback racing on the same opening send only one push", async () => {
  setup("cross-runtime");
  await Promise.all([run("worker"), run("fallback")]);
  assert.equal(sends.length, 1);
});

test("public label cache keeps semesters distinct, expires, throttles failed warming and discards removed watches", async () => {
  let now = 0, reads = 0, fail = false;
  const spring = { year: 2027, code: 1, index: "13913" };
  const fall = { ...spring, code: 9 };
  const cache = new SectionLabelCache(async keys => {
    reads++;
    if (fail) throw new Error("metadata offline");
    return keys.map(key => ({ ...key, label: key.code === 1 ? "Spring lecture" : "Fall laboratory" }));
  }, () => now);
  const active = [spring, spring, fall];
  cache.warm(active); await cache.idle();
  assert.equal(reads, 1);
  assert.equal(cache.get(spring), "Spring lecture"); assert.equal(cache.get(fall), "Fall laboratory");
  cache.warm(active); await cache.idle(); assert.equal(reads, 1);
  now = 300_001; assert.equal(cache.get(spring), undefined, "Expired public titles cannot be served");
  fail = true; cache.warm(active); await cache.idle(); assert.equal(reads, 2);
  cache.warm(active); await cache.idle(); assert.equal(reads, 2, "Warming failures do not hammer the database");
  now += 5_001; fail = false; cache.warm([spring]); await cache.idle();
  assert.equal(cache.get(spring), "Spring lecture"); assert.equal(cache.get(fall), undefined);
  cache.warm([]); assert.equal(cache.get(spring), undefined);
});

test("public names bridge only active refreshes and repeated feeds share one read", async () => {
  let now = 0, reads = 0;
  const key = { year: 2027, code: 1, index: "13913" };
  const keys = [key];
  const cache = new SectionLabelCache(async () => {
    reads++;
    return [{ ...key, label: "Name " + reads }];
  }, () => now);
  cache.warm(keys); await cache.idle();
  now = 6000; cache.warm(keys);
  now = 300000; cache.warm(keys);
  assert.equal(cache.get(key), "Name 1");
  cache.warm(keys); await cache.idle();
  assert.equal(cache.get(key), "Name 2");
  assert.equal(reads, 2);
  now = 600000; cache.warm(keys);
  now += 10001;
  assert.equal(cache.get(key), undefined);
  cache.warm([]); await cache.idle();
  assert.equal(cache.get(key), undefined);
});

test("cached labels remove the opening's label read while preserving alternate titles and fresh subscription checks", async () => {
  setup("warm-label"); listingTitles = { "13913": "PHYSICS LECTURE" };
  const cache = createWorkerLabelCache();
  cache.warm([{ year: 2027, code: 1, index: "13913" }]); await cache.idle();
  let labels = 0, subscriptionsRead = 0;
  onLookup = kind => { if (kind === "label") labels++; else subscriptionsRead++; };
  await pollOnce({ labelCache: cache });
  assert.equal(labels, 0, "No course-name network request on the warm dispatch path");
  assert.equal(subscriptionsRead, 1);
  assert.equal(sends.length, 1);
  const label = cache.get({ year: 2027, code: 1, index: "13913" });
  assert.match(label!, /PHYSICS LECTURE/); assert.doesNotMatch(label!, /LAB|ORGANIC/);
  watches[0].last_status = false; watches[0].notified_at = null; subscriptions.clear();
  await pollOnce({ labelCache: cache });
  assert.equal(subscriptionsRead, 2); assert.equal(sends.length, 1, "Cached public metadata cannot retain a removed phone subscription");
  await cache.idle();
});

test("background title warming does not block checking and does not retain a removed key after completing", async () => {
  setup("nonblocking-warm"); open.clear();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const cache = new SectionLabelCache(async keys => { await gate; return keys.map(key => ({ ...key, label: "Lecture" })); });
  try {
    await Promise.race([pollOnce({ labelCache: cache }), new Promise((_, reject) => realSetTimeout(() => reject(new Error("Metadata warming held up polling")), 1000))]);
    assert.equal(sends.length, 0);
    cache.warm([]);
  } finally { release(); await cache.idle(); }
  assert.equal(cache.get({ year: 2027, code: 1, index: "13913" }), undefined);
});

test("cached labels still require the atomic claim when worker and fallback race", async () => {
  setup("warm-claim-race");
  const cache = createWorkerLabelCache();
  cache.warm([{ year: 2027, code: 1, index: "13913" }]); await cache.idle();
  await Promise.all([pollOnce({ labelCache: cache }), run("fallback")]);
  assert.equal(sends.length, 1);
});

test("background label reads use batches of at most 100 and at most two concurrent requests", async () => {
  setup("label-batches");
  const originalFetch = globalThis.fetch;
  let active = 0, maxActive = 0;
  const sizes: number[] = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    if (!url.pathname.endsWith("/sections")) return originalFetch(input, options);
    sizes.push(url.searchParams.get("index_number")!.slice(4, -1).split(",").length);
    active++; maxActive = Math.max(maxActive, active);
    assert.ok(options?.signal, "Background reads must have a timeout signal");
    try {
      await new Promise(resolve => realSetTimeout(resolve, 10));
      return await originalFetch(input, options);
    } finally { active--; }
  };
  try {
    const cache = createWorkerLabelCache();
    cache.warm(Array.from({ length: 205 }, (_, i) => ({ year: 2027, code: 1, index: String(10000 + i) })));
    await cache.idle();
    assert.deepEqual(sizes, [100, 100, 5]); assert.equal(maxActive, 2);
    assert.ok(cache.get({ year: 2027, code: 1, index: "10204" }));
  } finally { globalThis.fetch = originalFetch; }
});

test("controlled slow-label comparison measures dispatch improvement without changing cadence", async () => {
  const keys: SectionLabelKey[] = [{ year: 2027, code: 1, index: "13913" }];
  setup("comparison-warmup");
  const cache = createWorkerLabelCache(); cache.warm(keys); await cache.idle();
  const elapsed: Record<string, number[]> = { cold: [], warm: [] };
  for (let i = 0; i < 3; i++) {
    for (const mode of ["cold", "warm"] as const) {
      setup(`comparison-${mode}-${i}`);
      delays = { label: 200, claim: 70, subscription: 70, push: 30 };
      const started = performance.now();
      await pollOnce(mode === "warm" ? { labelCache: cache } : {});
      elapsed[mode].push(performance.now() - started);
      assert.equal(sends.length, 1);
    }
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[1];
  console.log(`[dispatch-comparison] ${JSON.stringify({ controlledDelaysMs: { label: 200, claim: 70, subscription: 70, push: 30 }, coldMedianMs: Math.round(median(elapsed.cold)), warmMedianMs: Math.round(median(elapsed.warm)), phoneMeasured: false })}`);
  assert.ok(median(elapsed.warm) < median(elapsed.cold), "The warm path should not wait on the injected slow title lookup");
  await cache.idle();
});

test("worker starts the fresh feed before the watch read finishes and does not fetch a known semester twice", async () => {
  setup("prefetch-feed");
  let release!: () => void;
  holdWatches = new Promise<void>(resolve => { release = resolve; });
  const feeds: number[] = [];
  onFeed = term => { feeds.push(term); };
  const running = pollOnce({ prefetchTerms: [{ year: 2027, code: 1 }, { year: 2027, code: 1 }] });
  try {
    assert.deepEqual(feeds, [1], "The feed starts immediately, without waiting for the watch-list round trip");
    assert.equal(sends.length, 0, "Prefetching alone cannot authorize a notification");
  } finally { release(); await running; }
  assert.deepEqual(feeds, [1]);
  assert.equal(sends.length, 1);
});

test("worker discovers new semesters and still waits for unused prefetched feeds after a watch is removed", async () => {
  setup("prefetch-removed");
  watches = [];
  let release!: () => void;
  holdTerm = { code: 9, gate: new Promise<void>(resolve => { release = resolve; }) };
  let settled = false;
  const running = pollOnce({ prefetchTerms: [{ year: 2027, code: 9 }] }).then(result => { settled = true; return result; });
  try {
    await new Promise(resolve => realSetTimeout(resolve, 20));
    assert.equal(settled, false, "No background feed may outlive its cycle");
    assert.equal(sends.length, 0, "Removed watches never notify from a cached list");
  } finally { release(); await running; }
  setup("prefetch-new-term", 2); watches[1].term_code = 9;
  const feeds: number[] = []; onFeed = term => { feeds.push(term); };
  await pollOnce({ prefetchTerms: [{ year: 2027, code: 1 }] });
  assert.deepEqual(feeds.sort(), [1, 9]);
  assert.equal(sends.length, 2);
});

test("subsecond cadence includes request time, never overlaps long cycles and retains failure backoff", () => {
  assert.equal(100 + pollDelay(100, 0, 0), 250);
  assert.equal(100 + pollDelay(100, 0, 1), 350);
  assert.equal(138 + pollDelay(138, 0, 0), 250, "Observed fast Ubuntu cycles include work time in the interval");
  assert.equal(pollDelay(300, 0, 0), 100, "Cycles that exceed the target still rest before the next read");
  assert.equal(pollDelay(934, 0, 0), 100, "An observed slow cycle finishes before the minimum rest begins");
  assert.equal(pollDelay(2000, 0, 0), 100);
  assert.equal(pollDelay(100, 1, 0), 5000);
  assert.equal(pollDelay(100, 8, 1), 30_800);
  assert.equal(pollDelay(100, 0, 0, 120_000), 120_000, "Explicit feed cooldown wins even if another semester succeeded");
  assert.equal(pollDelay(100, 1, 0, 120_000), 120_000);
});

test("server timing uses a monotonic clock and measures accepted work and failed stages separately", async () => {
  let now = 100;
  const timing = new AlertTiming(80, () => now);
  const value = await timing.measure("claim", async () => { now += 30; return "claimed"; });
  assert.equal(value, "claimed");
  await timing.measure("push", async () => { now += 50; });
  assert.deepEqual(timing.summary("accepted"), { outcome: "accepted", queueMs: 20, totalMs: 100, stagesMs: { claim: 30, push: 50 } });
  await assert.rejects(timing.measure("subscription", async () => { now += 10; throw new Error("lookup failed"); }));
  assert.equal(timing.summary("retry").stagesMs.subscription, 10);
});

test("Rutgers retry delays survive feed errors and accept seconds or HTTP dates", async () => {
  setup("feed-cooldown"); failFeed = true; feedRetryAfter = "120";
  const result = await pollOnce({ prefetchTerms: [{ year: 2027, code: 1 }] });
  assert.equal(result.termErrors[0].retryAfterMs, 120_000);
  assert.equal(result.termsChecked.length, 0);
  assert.equal(sends.length, 0);
  assert.equal(retryAfterDelay("120", 0), 120_000);
  assert.equal(retryAfterDelay(new Date(120_000).toUTCString(), 0), 120_000);
  assert.equal(retryAfterDelay("-1", 0), 0);
  assert.equal(retryAfterDelay("1.5", 0), 0);
  for (const header of [null, "", "bad value", "-1"]) assert.equal(retryAfterDelay(header, clock), 0);
});

test("prefetched feed failures report normally; a failed watch read drains outstanding feed work before rejecting", async () => {
  setup("prefetch-failure");
  failFeed = true;
  const result = await pollOnce({ prefetchTerms: [{ year: 2027, code: 1 }] });
  assert.equal(result.termErrors.length, 1);
  assert.equal(result.termsChecked.length, 0);
  assert.equal(sends.length, 0);
  assert.equal(watches[0].last_status, false, "A failed feed cannot claim or close a watch");
  setup("prefetch-watch-failure"); failWatchRead = true;
  let release!: () => void;
  holdTerm = { code: 1, gate: new Promise<void>(resolve => { release = resolve; }) };
  let settled = false;
  const running = pollOnce({ prefetchTerms: [{ year: 2027, code: 1 }] });
  const rejected = assert.rejects(running).then(() => { settled = true; });
  try {
    await new Promise(resolve => realSetTimeout(resolve, 20));
    assert.equal(settled, false);
    assert.equal(sends.length, 0);
  } finally { release(); await rejected; }
});

test("worker and fallback racing on a pending retry send only one retry", async () => {
  setup("cross-runtime-retry");
  failOnce.add(watches[0].device_id);
  await run("worker");
  assert.equal(watches[0].notified_at, null);
  clock += 5_001;
  await Promise.all([run("worker"), run("fallback")]);
  assert.equal(sends.length, 2);
  assert.ok(watches[0].notified_at);
});

test("backoff caps at one minute and resets after success", () => {
  let now = 0;
  const retry = new PushRetryState(() => now);
  for (const delay of [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]) {
    retry.failed("test");
    assert.equal(retry.canAttempt("other"), true);
    now += delay - 1;
    assert.equal(retry.canAttempt("test"), false);
    now++;
    assert.equal(retry.canAttempt("test"), true);
  }
  retry.reset("test");
  retry.failed("test");
  now += 5_000;
  assert.equal(retry.canAttempt("test"), true);
});

test("provider Retry-After takes priority over the normal backoff", () => {
  let now = 0;
  const retry = new PushRetryState(() => now);
  retry.failed("seconds", "120");
  now = 119_999;
  assert.equal(retry.canAttempt("seconds"), false);
  now++;
  assert.equal(retry.canAttempt("seconds"), true);
  retry.failed("date", new Date(now + 300_000).toUTCString());
  now += 299_999;
  assert.equal(retry.canAttempt("date"), false);
  now++;
  assert.equal(retry.canAttempt("date"), true);
  retry.failed("invalid", "not a date");
  now += 5_000;
  assert.equal(retry.canAttempt("invalid"), true);
});

test("closure confirmation resets after an open reading or a changed delivery generation", () => {
  let now = 0;
  const state = new CloseConfirmationState(() => now);
  assert.equal(state.observe("watch", false, true, "first"), false);
  now = 5_999;
  assert.equal(state.observe("watch", false, true, "first"), false);
  now = 6_000;
  assert.equal(state.observe("watch", false, true, "first"), true);
  assert.equal(state.observe("watch", true, true, "first"), false);
  assert.equal(state.observe("watch", false, true, "first"), false);
  now += 6_000;
  assert.equal(state.observe("watch", false, true, "newer"), false);
  now += 6_000;
  assert.equal(state.observe("watch", false, true, "newer"), true);
  state.retain(new Set());
  assert.equal(state.observe("watch", false, true, "newer"), false);
});

test("fallback sends other opening alerts before waiting to confirm closures", async () => {
  setup("fallback-no-opening-delay", 2);
  open = new Set([watches[0].index_number]);
  watches[1].last_status = true;
  watches[1].notified_at = new Date(clock).toISOString();
  let waited = false;
  onConfirmationWait = () => {
    waited = true;
    assert.deepEqual(sends, [watches[0].device_id], "The opening push is already sent");
  };
  await run("fallback");
  assert.equal(waited, true);
  assert.equal(watches[1].last_status, false);
});

test("both senders use the stored custom origin and preserve legacy subscriptions", async () => {
  for (const mode of ["worker", "fallback"] as const) {
    for (const app_origin of ["https://ruabsniper.xyz", null]) {
      setup("origin-" + mode);
      const device = watches[0].device_id;
      subscriptionOverrides.set(device, { endpoint: "https://push.example.test/" + device, p256dh: "test", auth: "test", app_origin });
      await run(mode); assert.deepEqual(sends, [device]);
    }
  }
});

test("startup warms real request preparation once without sending a push", async t => {
  setup("prepare-only");
  const { warmPushPreparation } = await import("../lib/webPush.js");
  const details = t.mock.method(webpush, "generateRequestDetails");
  assert.equal(warmPushPreparation(), true);
  assert.equal(warmPushPreparation(), true);
  assert.equal(details.mock.calls.length, 1);
  assert.equal(details.mock.calls[0].arguments[0].endpoint, "https://push.invalid/warmup");
  assert.deepEqual(sends, []);
});

test("parallel push starts before directClaim finishes and prevents duplicate re-sends on claim error", async () => {
  const { createOptimisticPush } = await import("../lib/optimisticPush.js");
  setup("parallel-push");
  const w = watches[0];
  const labelCache = createWorkerLabelCache();
  labelCache.warm([{ year: w.term_year, code: w.term_code, index: w.index_number }]);
  // Ensure the label cache has warmed before the opening runs.
  await labelCache.idle();

  const state = createOptimisticPush();
  state.setHeartbeatOk();
  state.setSubscriptions([{
    device_id: w.device_id,
    endpoint: `https://push.example.test/${w.device_id}`,
    p256dh: "test",
    auth: "test",
    app_origin: "https://ruab-sniper.vercel.app",
  }]);

  let releaseClaim!: () => void;
  const claimGate = new Promise<void>(resolve => { releaseClaim = resolve; });
  let pushStartedDuringClaim = false;
  let claimCalls = 0;

  const directClaim = {
    warm: async () => {},
    stats: () => ({ claims: claimCalls, reused: claimCalls, failures: 0 }),
    close: async () => {},
    claim: async () => {
      claimCalls++;
      await claimGate;
      return {
        claimed: true,
        reused: true,
        subscription: {
          data: { endpoint: `https://push.example.test/${w.device_id}`, p256dh: "test", auth: "test", app_origin: "https://ruab-sniper.vercel.app" },
          error: null,
        },
      };
    },
  };

  onSend = (device) => {
    if (device === w.device_id && claimCalls === 1) pushStartedDuringClaim = true;
  };
  const pollPromise = pollOnce({
    suppliedFeed: { term: { year: w.term_year, code: w.term_code }, openSet: new Set([w.index_number]), feedMs: 1 },
    labelCache,
    warmLabels: false,
    directClaim,
    optimisticPush: state,
  });
  try {
    await new Promise(resolve => realSetTimeout(resolve, 15));
    assert.equal(pushStartedDuringClaim, true, "Push started in parallel before the DB claim resolved");
  } finally {
    releaseClaim();
    await pollPromise;
  }
  assert.deepEqual(sends, [w.device_id]);

  // If both directClaim and the REST fallback fail after Apple already accepted
  // a push, the local sent guard blocks a duplicate on the very next cycle.
  sends.length = 0;
  w.last_status = false;
  w.notified_at = null;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/watches?") && init?.method === "PATCH") {
      return new Response(JSON.stringify({ message: "db unavailable" }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
    return originalFetch(input, init);
  };
  const failingClaim = {
    warm: async () => {},
    stats: () => ({ claims: 1, reused: 1, failures: 1 }),
    close: async () => {},
    claim: async () => { throw new Error("network blip"); },
  };
  try {
    await pollOnce({
      suppliedFeed: { term: { year: w.term_year, code: w.term_code }, openSet: new Set([w.index_number]), feedMs: 1 },
      labelCache,
      warmLabels: false,
      directClaim: failingClaim,
      optimisticPush: state,
    });
    assert.equal(sends.length, 1);
    assert.equal(state.wasRecentlySent(w.id), true);

    // Next cycle while the watch still appears open sends zero duplicate alerts.
    await pollOnce({
      suppliedFeed: { term: { year: w.term_year, code: w.term_code }, openSet: new Set([w.index_number]), feedMs: 1 },
      labelCache,
      warmLabels: false,
      directClaim: failingClaim,
      optimisticPush: state,
    });
    assert.equal(sends.length, 1, "No duplicate alert on subsequent cycle after claim failure");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("warm pool timing prevents any gap between TLS TTL expiration and replenishment cadence", async () => {
  const { WARM_PRECONNECT_TTL_MS, WARM_REFRESH_INTERVAL_MS, WARM_MIN_REMAINING_MS } = await import("../lib/webPush.js");
  assert.ok(WARM_PRECONNECT_TTL_MS - WARM_REFRESH_INTERVAL_MS < WARM_MIN_REMAINING_MS,
    "Every refresh tick must trigger replacement before sockets approach expiration");
  // Even if one entire refresh tick fails or is delayed, the previous batch stays alive past the next tick.
  assert.ok(WARM_PRECONNECT_TTL_MS > WARM_REFRESH_INTERVAL_MS * 2,
    "Warm TTL spans more than two refresh intervals");
});

test("stale push origins are removed on missing, deleted, or disappeared subscriptions but kept on in-flight renewal", async () => {
  const {
    rememberPushOrigin,
    forgetPushOrigin,
    getPushOrigin,
    syncPushOrigins,
    sendPushToDevice,
  } = await import("../lib/webPush.js");

  rememberPushOrigin("dev-a", "https://fcm.googleapis.com/fcm/send/secret-a");
  rememberPushOrigin("dev-b", "https://web.push.apple.com/secret-b");
  assert.equal(getPushOrigin("dev-a"), "https://fcm.googleapis.com");
  assert.equal(getPushOrigin("dev-b"), "https://web.push.apple.com");

  // Authoritative snapshot drops dev-a and ignores invalid/http endpoints.
  syncPushOrigins([
    { device_id: "dev-b", endpoint: "https://web.push.apple.com/renewed-b" },
    { device_id: "dev-http", endpoint: "http://insecure.example.test/x" },
  ]);
  assert.equal(getPushOrigin("dev-a"), undefined);
  assert.equal(getPushOrigin("dev-b"), "https://web.push.apple.com");
  assert.equal(getPushOrigin("dev-http"), undefined);

  // Explicit missing subscription (!data) in sendPushToDevice clears the cached origin.
  setup("origin-missing");
  const missingDev = watches[0].device_id;
  rememberPushOrigin(missingDev, "https://fcm.googleapis.com/fcm/send/old");
  subscriptions.delete(missingDev);
  const skipped = await sendPushToDevice(missingDev, { title: "t", body: "b", url: "/register?index=13913&year=2027&code=1" }, { data: null, error: null });
  assert.equal(skipped, "skipped");
  assert.equal(getPushOrigin(missingDev), undefined);

  // Confirmed 410 deletion removes the stale origin.
  setup("origin-expired");
  const expiredDev = watches[0].device_id;
  rememberPushOrigin(expiredDev, "https://fcm.googleapis.com/fcm/send/old");
  expired.add(expiredDev);
  const expiredRes = await sendPushToDevice(expiredDev, { title: "t", body: "b", url: `/register?index=${watches[0].index_number}&year=2027&code=1` });
  assert.equal(expiredRes, "skipped");
  assert.equal(getPushOrigin(expiredDev), undefined);

  // In-flight renewal during 410 (delete matches 0 rows) must NOT wipe the origin hint.
  setup("origin-renewed");
  const renewedDev = watches[0].device_id;
  const oldSub = { endpoint: `https://push.example.test/${renewedDev}`, p256dh: "old", auth: "old", app_origin: "https://ruab-sniper.vercel.app" };
  subscriptionOverrides.set(renewedDev, oldSub);
  rememberPushOrigin(renewedDev, oldSub.endpoint);
  expired.add(renewedDev);
  onSend = () => {
    subscriptionOverrides.set(renewedDev, { endpoint: `https://fcm.googleapis.com/fcm/send/${renewedDev}-new`, p256dh: "new", auth: "new", app_origin: "https://ruab-sniper.vercel.app" });
  };
  const renewedRes = await sendPushToDevice(renewedDev, { title: "t", body: "b", url: `/register?index=${watches[0].index_number}&year=2027&code=1` }, { data: oldSub, error: null });
  assert.equal(renewedRes, "retry");
  assert.equal(getPushOrigin(renewedDev), "https://push.example.test");
  onSend = undefined;

  // directClaim returning { data: null, error: null } clears the origin hint immediately.
  setup("origin-direct-missing");
  const directDev = watches[0].device_id;
  rememberPushOrigin(directDev, "https://fcm.googleapis.com/fcm/send/stale");
  await pollOnce({
    suppliedFeed: { term: { year: 2027, code: 1 }, openSet: new Set([watches[0].index_number]), feedMs: 1 },
    warmLabels: false,
    directClaim: {
      warm: async () => {},
      stats: () => ({ claims: 1, reused: 1, failures: 0 }),
      close: async () => {},
      claim: async () => ({ claimed: true, reused: true, subscription: { data: null, error: null } }),
    },
  });
  assert.equal(getPushOrigin(directDev), undefined);

  // Clean up test hint.
  forgetPushOrigin("dev-b");
  assert.equal(getPushOrigin("dev-b"), undefined);
});
