import assert from "node:assert/strict";
import test from "node:test";
import { WatchMirror, WATCH_RECONCILE_MS } from "../lib/watchMirror.js";
import { WatchRevision } from "../lib/watchRevision.js";

test("compact revision checks detect changes even if the change stream silently drops them",async()=>{
  let revision='a'.repeat(32),rows=[{id:'a',state:false}],reads=0;
  const mirror=new WatchMirror(async()=>{reads++;return rows;});mirror.setConnected(true);
  const guard=new WatchRevision(async()=>revision,async()=>{mirror.invalidate();await mirror.read();});
  await guard.check();await guard.check();assert.equal(reads,1);
  rows=[{id:'a',state:true}];revision='b'.repeat(32);
  await guard.check();assert.equal((await mirror.read())[0].state,true);assert.equal(reads,2);
  rows=[{id:'b',state:false}];revision='c'.repeat(32);
  await guard.check();assert.deepEqual(await mirror.read(),rows);assert.equal(reads,3);
});

test("revision failure never certifies a cached snapshot and later checks can recover",async()=>{
  let fail=true,refreshes=0;
  const guard=new WatchRevision(async()=>{if(fail)throw Error('unavailable');return 'a'.repeat(32);},async()=>{refreshes++;});
  await assert.rejects(guard.check(),/unavailable/);assert.equal(refreshes,0);
  fail=false;await guard.check();assert.equal(refreshes,1);
});

test("changes committed during a snapshot are rechecked rather than marking a later revision as already loaded",async()=>{
  let revision='a'.repeat(32),refreshes=0;
  const guard=new WatchRevision(async()=>revision,async()=>{refreshes++;revision='b'.repeat(32);});
  await guard.check();await guard.check();assert.equal(refreshes,2);
});

test("one hour of fast seat cycles uses 12 watch snapshots instead of 12,000",async()=>{
  let now=0,reads=0;
  const rows=Array.from({length:150},(_,i)=>({id:String(i),device_id:`device-${i}`,index_number:String(10000+i),last_status:false,notified_at:null}));
  const mirror=new WatchMirror(async()=>{reads++;return rows;},()=>now,WATCH_RECONCILE_MS);mirror.setConnected(true);
  const revision=new WatchRevision(async()=> 'a'.repeat(32),async()=>{mirror.invalidate();await mirror.read();});
  for(let i=0;i<12000;i++){await revision.check();assert.equal((await mirror.read()).length,150);now+=300;}
  assert.equal(reads,12);
  const before=12000*Buffer.byteLength(JSON.stringify(rows)),after=mirror.snapshotBytes;
  assert.ok(after<=before/200);
  console.log(`[watch-bandwidth-simulation] ${JSON.stringify({cycles:12000,rows:150,oldSnapshots:12000,newSnapshots:reads,snapshotReductionPercent:Math.round((1-after/before)*10000)/100,revisionChecks:revision.checks,estimatedJsonReductionPercent:Math.round((1-(after+revision.checks*34)/before)*10000)/100,seatCadenceMs:300})}`);
});

test("delayed stream events cannot certify an older state over an already-observed database revision", async () => {
  const current = [{ id: "watch", state: "new" }];
  let reads = 0, overlap = true;
  const mirror = new WatchMirror(async () => {
    reads++;
    if (overlap) {
      overlap = false;
      guard.invalidate(); mirror.invalidate();
      mirror.put({ id: "watch", state: "old" });
    }
    return current;
  }, Date.now, WATCH_RECONCILE_MS);
  const guard = new WatchRevision(async () => "a".repeat(32), async () => { mirror.invalidate(); await mirror.read(); });
  mirror.setConnected(true);
  await guard.check();
  // This is source.read's final authoritative read after the compact guard.
  assert.deepEqual(await mirror.read(), current);
  await guard.check(); assert.equal(reads, 3, "An event overlapping refresh prevents certification of that refresh");
  guard.invalidate(); mirror.invalidate(); mirror.put({ id: "watch", state: "even older" });
  await guard.check(); assert.deepEqual(await mirror.read(), current);
  assert.equal(reads, 4, "An unchanged database revision still corrects a delayed event immediately");
});

test("inserts, updates and deletes are visible on the next read without waiting for a timer",async()=>{
  const mirror=new WatchMirror(async()=>[{id:'a',status:false}]);mirror.setConnected(true);await mirror.read();
  mirror.put({id:'b',status:false});assert.equal((await mirror.read()).length,2);
  mirror.put({id:'a',status:true});assert.equal((await mirror.read()).find(r=>r.id==='a')?.status,true);
  mirror.remove('b');assert.equal((await mirror.read()).length,1);assert.equal(mirror.snapshots,1);
});

test("changes received during a snapshot aren't erased by the snapshot",async()=>{
  let release!:(rows:{id:string;status:boolean}[])=>void;
  const mirror=new WatchMirror(()=>new Promise(resolve=>{release=resolve;}));mirror.setConnected(true);
  const pending=mirror.read();await Promise.resolve();
  mirror.put({id:'a',status:true});mirror.remove('b');mirror.put({id:'c',status:false});
  release([{id:'a',status:false},{id:'b',status:false}]);
  assert.deepEqual(await pending,[{id:'a',status:true},{id:'c',status:false}]);
});

test("connection gaps immediately restore fresh reads, reconnects reconcile, and failures never return stale data",async()=>{
  let rows=[{id:'a'}],fail=false,reads=0;
  const mirror=new WatchMirror(async()=>{reads++;if(fail)throw Error('Database unavailable');return rows;});
  mirror.setConnected(true);await mirror.read();mirror.setConnected(false);rows=[{id:'b'}];
  assert.deepEqual(await mirror.read(),rows);await mirror.read();assert.equal(reads,3);
  fail=true;await assert.rejects(mirror.read(),/unavailable/);fail=false;
  mirror.setConnected(true);assert.deepEqual(await mirror.read(),rows);await mirror.read();assert.equal(reads,5);
});

test("a disconnect during a snapshot forces another fresh read and callers cannot mutate the mirror",async()=>{
  let release!:(rows:{id:string}[])=>void,reads=0;
  const mirror=new WatchMirror(async()=>{reads++;if(reads===1)return await new Promise(resolve=>{release=resolve;});return [{id:'fresh'}];});
  mirror.setConnected(true);const pending=mirror.read();await Promise.resolve();mirror.setConnected(false);release([{id:'old'}]);await pending;
  const result=await mirror.read();result[0].id='changed';assert.equal(reads,2);
  mirror.setConnected(true);const fresh=await mirror.read();assert.equal(fresh[0].id,'fresh');
});

test("missed events are corrected by periodic authoritative reconciliation",async()=>{
  let now=0,rows=[{id:'a'}];const mirror=new WatchMirror(async()=>rows,()=>now,60_000);mirror.setConnected(true);await mirror.read();
  rows=[{id:'b'}];now=60_000;assert.deepEqual(await mirror.read(),rows);assert.equal(mirror.snapshots,2);
});

test("concurrent readers share one snapshot and malformed-event invalidation requires a refresh",async()=>{
  let reads=0;const mirror=new WatchMirror(async()=>{reads++;return [{id:'a'}];});mirror.setConnected(true);
  await Promise.all(Array.from({length:20},()=>mirror.read()));assert.equal(reads,1);
  mirror.invalidate();await mirror.read();assert.equal(reads,2);
});
