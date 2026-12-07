import assert from 'node:assert/strict';
import test from 'node:test';
import {getProfessor} from '../lib/rmp.js';
import {planRmpRefresh,type SavedRmpMatch} from '../lib/rmpRefresh.js';

test('known RMP profiles refresh daily, unknown matches retry weekly, and oldest overdue names cannot starve',()=>{
  const now=Date.parse('2026-12-07T00:00:00Z'),day=86_400_000;
  const row=(name:string,age:number,known=true):SavedRmpMatch=>({instructor_name:name,rmp_legacy_id:known?'2129323':null,
    confidence:known?1:0,match_method:known?'exact':'none',updated_at:new Date(now-age*day).toISOString()});
  const saved=[row('fresh',0.5),row('daily',1),row('old',10),row('unknown',3,false),row('retry',7,false)];
  assert.deepEqual(planRmpRefresh(['fresh','daily','old','unknown','retry','new','staff','new'],saved,now).map(r=>r.name),['new','old','retry','daily']);
  const many=Array.from({length:1300},(_,i)=>row(`prof${i}`,1+i/1000));
  const first=planRmpRefresh(many.map(r=>r.instructor_name),many,now);
  assert.equal(first.length,1200);assert.equal(first[0].name,'prof1299');
  const refreshed=many.map(r=>first.some(p=>p.name===r.instructor_name)?{...r,updated_at:new Date(now).toISOString()}:r);
  assert.equal(planRmpRefresh(many.map(r=>r.instructor_name),refreshed,now).length,100);
});

test('direct RMP refresh validates exact profile, Rutgers identity and counts before replacing saved metadata',async()=>{
  const originalFetch=globalThis.fetch;
  const node={legacyId:2129323,firstName:'Chitra',lastName:'Ponnusamy',numRatings:123,avgRating:4.8,school:{legacyId:825}};
  let response:unknown={data:{node}};
  let status=200;
  globalThis.fetch=async(_input,options)=>{
    const body=JSON.parse(String(options?.body));
    assert.equal(Buffer.from(body.variables.id,'base64').toString(),'Teacher-2129323');
    return new Response(JSON.stringify(response),{status});
  };
  try{
    const profile=await getProfessor('2129323');assert.equal(profile.numRatings,123);assert.equal(profile.legacyId,'2129323');
    for(const invalid of [null,{...node,legacyId:2567954},{...node,school:{legacyId:999}},{...node,numRatings:null},{...node,numRatings:-1},{...node,avgRating:9}]){
      response={data:{node:invalid}};await assert.rejects(getProfessor('2129323'),/keeping the previous ratings/);
    }
    response={errors:[{message:'Source unavailable'}]};await assert.rejects(getProfessor('2129323'),/keeping the previous ratings/);
    status=429;await assert.rejects(getProfessor('2129323'),/429/);
    await assert.rejects(getProfessor('../other'),/Invalid RMP profile ID/);
  }finally{globalThis.fetch=originalFetch;}
});
