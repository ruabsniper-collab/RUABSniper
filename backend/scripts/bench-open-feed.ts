// No network or database. Recreate the same 24 synthetic feeds as the Rust trial.
import { OpenFeedDecoder } from "../lib/soc.js";
import assert from "node:assert/strict";

function baseline(text:string) {
  const rows=JSON.parse(text);
  if(!Array.isArray(rows)) throw Error();
  const open=new Set<string>();
  for(let i=0;i<rows.length;i++){
    const id=String(rows[i]);
    if(!/^[0-9]{1,6}$/.test(id)) throw Error();
    open.add(id);
  }
  return open;
}
const fmt=(x:number)=>String(x).padStart(5,"0");
for(const [size,n] of [[1000,160],[5000,160],[5000,800],[5000,5000],[10000,5000]] as const){
  const watches=Array.from({length:n},(_,i)=>fmt(i*3011%16000));
  const frames=Array.from({length:24},(_,t)=>Buffer.from(JSON.stringify(Array.from({length:size},(_,i)=>{
    const x=(i*7919+13*t)%16000;
    return i%7===0&&x>=10000?x:fmt(x);
  }))));
  const decoder=new OpenFeedDecoder();
  const out=new Uint8Array(n);
  const expected=frames.map(b=>{
    const set=baseline(b.toString());
    assert.deepEqual([...decoder.decode("check",b.toString())],[...set]);
    return Uint8Array.from(watches.map(id=>Number(set.has(id))));
  });
  for(const mode of ["baseline","changed","identical"]){
    const samples:number[]=[];
    for(let k=0;k<672;k++){
      const f=mode==="identical"?0:k%24;
      const start=performance.now();
      const text=frames[f]!.toString();
      const set=mode==="baseline"?baseline(text):decoder.decode(mode,text);
      for(let j=0;j<n;j++)out[j]=Number(set.has(watches[j]!));
      const elapsed=performance.now()-start;
      if(k>=192)samples.push(elapsed);
      assert.deepEqual(out,expected[f]);
    }
    samples.sort((a,b)=>a-b);
    console.log(size,n,mode,samples[240]!.toFixed(3),samples[456]!.toFixed(3));
  }
}
