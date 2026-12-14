import assert from "node:assert/strict";
import test from "node:test";
import { SeatObservations, type Opening } from "../lib/seatObservations.js";
import { WorkerHealth, heartbeatUrl } from "../lib/workerHealth.js";

const spring = {year:2027,code:1}, fall = {year:2027,code:9};
const empty = new Set<string>(), open = new Set(["13913"]);

test("monitor needs successful sync and dispatch for each current term, allowing no watches", () => {
  const h = new WorkerHealth();
  assert.equal(h.ready(0),false);
  h.sync(new Set(),0);
  assert.equal(h.ready(1),true);
  h.sync(new Set(["2027-1","2027-9"]),100);
  h.success(spring,120);
  assert.equal(h.ready(150),false);
  h.success(fall,200);
  assert.equal(h.ready(201),true);
  assert.equal(h.ready(30100),false);
  h.sync(new Set(["2027-1","2027-9"]),30120);
  assert.equal(h.ready(30121),false);
  h.sync(new Set(["2027-9"]),30130);
  assert.equal(h.ready(30131),true);
  assert.equal(h.ready(30200),false);
});
test("monitor accepts only a private Healthchecks ping URL", () => {
  const url = "https://hc-ping.com/01234567-abcd-4321-aaaa-123456789abc";
  assert.equal(heartbeatUrl(url),url);
  for (const invalid of [undefined, "bad", url+"/fail",url.replace("https","http"),url.replace(".com",".com.example.org")])
    assert.equal(heartbeatUrl(invalid),null);
});
test("ignore initially open seats, short glitches, gaps and restarts", async () => {
  const rows: Opening[] = [];
  const h = new SeatObservations(async batch => { rows.push(...batch); });
  h.observe(spring,open,0);
  h.observe(spring,empty,200);
  h.observe(spring,open,500);
  h.observe(spring,empty,600);
  h.observe(spring,open,9000);
  h.retain(new Set());
  h.observe(spring,open,9500);
  h.observe(fall,empty,9600);
  h.observe(fall,new Set(Array.from({length:100},(_,i)=>String(i))),9800);
  await h.flush();
  assert.deepEqual(rows,[]);
});
test("open-close flapping counts once and timing excludes the six-second close confirmation", async () => {
  const rows: Opening[] = [];
  const h = new SeatObservations(async batch => { rows.push(...batch); });
  h.observe(spring,empty,10);
  h.observe(spring,open,250);
  h.observe(spring,empty,400);
  h.observe(spring,open,700);
  h.observe(spring,empty,1250);
  h.observe(spring,empty,4200);
  h.observe(spring,empty,7250);
  h.observe(spring,open,7800);
  await h.flush();
  assert.deepEqual(rows.map(r=>[r.opened_ms,r.duration_ms]),[[250,1000],[7800,null]]);
});
test("a close arriving during an upload survives the acknowledgment and a failed retry", async () => {
  let resolve!: () => void;
  const batches: Opening[][] = [];
  const h = new SeatObservations(async batch => {
    batches.push(batch);
    if (batches.length===1) await new Promise<void>(done=>{resolve=done});
    if (batches.length===2) throw new Error("offline");
  });
  h.observe(spring,empty,10); h.observe(spring,open,200);
  const sending=h.flush();
  for (const t of [600,3600,6600]) h.observe(spring,empty,t);
  resolve(); await sending;
  await assert.rejects(h.flush(),/offline/);
  await h.flush(); await h.flush();
  assert.deepEqual(batches.map(r=>r[0].duration_ms),[null,400,400]);
});
test("separate semesters and never infer a duration across a missing feed", async () => {
  const rows: Opening[] = [];
  const h = new SeatObservations(async batch => { rows.push(...batch); });
  for (const term of [spring,fall]) {
    h.observe(term,empty,1); h.observe(term,open,100);
  }
  h.observe(spring,empty,10000); h.observe(spring,empty,14000); h.observe(spring,empty,17000);
  await h.flush();
  assert.deepEqual(rows.map(r=>[r.term_code,r.duration_ms]),[[1,null],[9,null]]);
});
