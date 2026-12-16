import assert from "node:assert/strict";
import test from "node:test";
import { SeatObservations, type Opening } from "../lib/seatObservations.js";
const spring = {year:2027,code:1}, fall = {year:2027,code:9};
const empty = new Set<string>(), open = new Set(["13913"]);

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

test("successful checkpoints exclude downtime, term removal and missed uploads", async () => {
  const spans: number[][] = [];
  let fail = true;
  const h = new SeatObservations(async () => { if (fail) throw Error("offline"); },
    async batch => { spans.push(...batch.map(s=>[s.start_ms,s.end_ms])); });
  h.observe(spring,empty,1);
  h.observe(spring,open,100);
  await assert.rejects(h.flush(true));
  assert.deepEqual(spans,[]);
  fail = false;
  h.observe(spring,open,10000);
  h.observe(spring,open,10100);
  h.retain(new Set());
  h.observe(spring,open,10200);
  h.observe(spring,open,10400);
  await h.flush(true);
  assert.deepEqual(spans,[[1,100],[10000,10100],[10200,10400]]);
});

test("the first returning poll after six seconds starts a separate opening",async()=>{
  const recorded: Opening[]=[];
  const h=new SeatObservations(async rows=>{recorded.push(...rows)});
  h.observe(spring,empty,1);
  h.observe(spring,open,50);
  h.observe(spring,empty,100);
  h.observe(spring,empty,3100);
  h.observe(spring,open,6100);
  await h.drain();
  assert.deepEqual(recorded.map(r=>[r.opened_ms,r.duration_ms]),[[50,50],[6100,null]]);
});

test("shutdown acknowledges all batches before advancing coverage",async()=>{
  const sizes:number[]=[];
  const h=new SeatObservations(async rows=>{sizes.push(rows.length)},async()=>{sizes.push(-1)});
  h.observe(spring,empty,1);
  for(let i=1;i<=41;i++) h.observe(spring,new Set(Array.from({length:i*25},(_,n)=>String(n))),i*100);
  const writing=h.flush();
  await h.drain();
  await writing;
  assert.deepEqual(sizes,[500,500,25,-1]);
});
