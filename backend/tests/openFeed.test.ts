import test from "node:test";
import assert from "node:assert/strict";
import { OpenFeedDecoder, fetchOpenIndexes } from "../lib/soc.js";

test("identical snapshots still fetch; changes never mutate prior snapshots", async t => {
  const decoder = new OpenFeedDecoder();
  const bodies = ['["00286",286,"00286"]','["00286",286,"00286"]','[286]', '[]'];
  t.mock.method(globalThis, "fetch", async () => new Response(bodies.shift()));
  const next = () => fetchOpenIndexes({year:2027,code:1},"NB",undefined,10000,decoder);
  const a = await next();
  assert.equal(await next(),a);
  assert.deepEqual([...(await next())],["286"]);
  assert.deepEqual([...(await next())],[]);
  assert.deepEqual([...a],["00286","286"]);
  assert.equal(bodies.length,0);
});

test("fallback, rejection and semester isolation", () => {
  const d = new OpenFeedDecoder();
  const a = d.decode("spring",'["123"]');
  assert.notEqual(d.decode("fall",'["123"]'),a);
  for(const text of ['[01]','[""]','[1,]','[1,,2]','["-1"]','["12a"]','[1234567]','null','[true]','["1]', '[1 2]','[1.5]','[2]x']){
    assert.throws(()=>d.decode("spring",text));
  }
  assert.equal(d.decode("spring",'["123"]'),a);
  assert.deepEqual([...d.decode("spring",' [ "00\\u0031", 2e2, 0, "123456" ] ')],["001","200","0","123456"]);
});

test("compact parser agrees with the original decoder on generated snapshots", () => {
  const d = new OpenFeedDecoder();
  for(let t=0;t<250;t++){
    const rows = Array.from({length:t},(_,i)=> i%3 ? String(i*t).padStart(1+t%6,"0") : i*t);
    assert.deepEqual([...d.decode("spring",JSON.stringify(rows))],[...new Set(rows.map(String))]);
  }
});
