import assert from 'node:assert/strict';
import test from 'node:test';
import {getProfessor,pickBestMatch,resolveProfessorMatch,type RmpCandidate} from '../lib/rmp.js';
import {compatibleProfessorFirstName, trustedRating} from '../../web/src/lib/professorIdentity.js';
import {planRmpRefresh,type SavedRmpMatch} from '../lib/rmpRefresh.js';

import {courseInstructors, reviewedName} from '../../web/src/lib/courseInstructors.js';
import {evidence} from '../scripts/audit-instructors.mjs';
import matches from '../../web/src/data/course-matches.json' with {type:'json'};

test("catalog matches require course evidence and stay within their reviewed scope", () => {
  const p={school:{legacyId:825},firstName:"Ada",lastName:"Example",department:"History",courseCodes:[{courseName:"CS111",courseCount:1}]};
  assert.equal(evidence(p,"01:198:111","Computer Science"),"CS111");
  assert.equal(evidence(p,"01:160:111","Chemistry"),undefined);
  assert.equal(evidence({...p,school:{legacyId:2}},"01:198:111","Computer Science"),undefined);
  for (const [last,first,id,codes] of matches as unknown as [string,string,string,string[]][]) {
    const section={term_year:2027,term_code:1,instructors:[last]} as Section;
    for (const code of codes) assert.deepEqual(courseInstructors(section,code),[(last+", "+first).toUpperCase()]);
    assert.equal(reviewedName(last,id),last+", "+first);
    assert.equal(reviewedName(last,"0"),last);
    assert.deepEqual(courseInstructors(section,"99:999:999"),[last]);
  }
});
import type {Section, ProfessorRmpMatch} from '../../web/src/types/db.js';

const candidate=(firstName:string,lastName='Shah',legacyId='3022419'):RmpCandidate=>({firstName,lastName,legacyId,
  department:null,avgRating:4,numRatings:20,wouldTakeAgainPercent:null,avgDifficulty:null});

test('a reviewed surname requires its exact course, semester, ID and both profile names', () => {
  const section = { term_year:2027, term_code:1, instructors:["PONNUSAMY"] } as Section;
  assert.deepEqual(courseInstructors(section, "11:400:106"), ["PONNUSAMY, CHITRA"]);
  assert.deepEqual(courseInstructors(section, "01:400:106"), ["PONNUSAMY"]);
  assert.deepEqual(courseInstructors({...section, term_code:9}, "11:400:106"), ["PONNUSAMY"]);
  const rating = { instructor_name:reviewedName("ponnusamy", "2129323"), rmp_legacy_id:"2129323", rmp_first_name:"Chitra",
    rmp_last_name:"Ponnusamy", profile_url:"https://www.ratemyprofessors.com/professor/2129323", num_ratings:124,
    avg_rating:4.8, confidence:1, match_method:"exact" } as ProfessorRmpMatch;
  assert.ok(trustedRating(rating));
  for (const wrong of [{ instructor_name:reviewedName("ponnusamy", "111") }, {rmp_last_name:"Ponnusam"}, {rmp_first_name:"Chirag"},
    {instructor_name:"ponnusamy, c"}, {profile_url:rating.profile_url + "0"}, {num_ratings:-1}, {avg_rating:6}])
    assert.equal(trustedRating({...rating,...wrong}), false);
});

test("Calculus II resolves both reviewed teachers without borrowing Martin's CS profile", () => {
  const section = { term_year:2027, term_code:1, instructors:["SHTELEN","MARTIN","VASQUEZ"] } as Section;
  assert.deepEqual(courseInstructors(section,"01:640:152"), ["SHTELEN, VLADIMIR","MARTIN","VASQUEZ, JENNIFER"]);
  assert.deepEqual(courseInstructors(section,"01:160:152"),section.instructors);
  assert.equal(reviewedName("shtelen","209196"),"shtelen, vladimir");
  assert.equal(reviewedName("vasquez","2817362"),"vasquez, jennifer");
  assert.equal(reviewedName("vasquez","209196"),"vasquez");
});

test('distinct reviewed profiles and incompatible middle initials are never decided by popularity', () => {
  const a = candidate("Alex J", "Lee", "1"), b = candidate("Alex M", "Lee", "2");
  assert.equal(pickBestMatch("lee, alex", [a,b]).method, "none");
  assert.equal(pickBestMatch("lee, alex j", [a,b]).candidate?.legacyId, "1");
  assert.equal(pickBestMatch("lee, alex", [{...b, numRatings:0},a]).candidate?.legacyId, "1");
  assert.equal(pickBestMatch("gonzález, josé", [candidate("Jose","Gonzalez")]).method, "exact");
});

test('shared surnames never compensate for a different first name',()=>{
  for(const [soc,wrong]of [['shah, rajiv','Manan'],['shah, zeal','Manan'],['shah, paru','Karan'],['ahmed, shahan','Saladin']]){
    assert.equal(pickBestMatch(soc,[candidate(wrong,soc.split(',')[0])]).method,'none');
    assert.equal(compatibleProfessorFirstName(soc,wrong),false);
  }
  assert.equal(pickBestMatch('shah, rajiv',[candidate('Manan'),candidate('Rajiv','Shah','123')]).candidate?.legacyId,'123');
  assert.equal(compatibleProfessorFirstName('ponnusamy, chitra', 'Chitra'),true);
  assert.equal(compatibleProfessorFirstName('garcia, jose','José'),true);
});

test('ambiguous initials and bare surnames do not pick whichever person has more reviews',()=>{
  const people=[candidate('Manan'),candidate('Maya','Shah','123')];
  assert.equal(pickBestMatch('shah',people).method,'none');
  assert.equal(pickBestMatch('shah, m',people).method,'none');
  assert.equal(pickBestMatch('nikpour',[candidate('Fereydoun','Nikpour')]).candidate?.firstName,'Fereydoun');
});

test("a reviewed secondary Rutgers listing requires the exact identity, profile and department", async t => {
  const chan = { ...candidate("Swee Hong", "Chan", "2973906"), department: "Mathematics", school: { legacyId: 824 } };
  let node = chan;
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: { node } }));
  const result = await resolveProfessorMatch("chan, swee hong", chan.legacyId);
  assert.equal(result.candidate?.legacyId, chan.legacyId);
  for (const override of [{ legacyId: "2973907" }, { firstName: "Curtis" }, { lastName: "Chang" },
    { department: "Physics" }, { school: { legacyId: 823 } }]) {
    node = { ...chan, ...override };
    await assert.rejects(getProfessor(node.legacyId), /verified/);
  }
});

test('refresh re-searches a wrong cached identity instead of preserving the wrong profile',async()=>{
  const original=globalThis.fetch;let calls=0;
  globalThis.fetch=async()=>{
    calls++;
    return new Response(JSON.stringify(calls===1?{data:{node:{...candidate('Manan'),school:{legacyId:825}}}}:
      {data:{newSearch:{teachers:{edges:[{node:candidate('Manan')}]}}}}));
  };
  try{assert.equal((await resolveProfessorMatch('shah, rajiv','3022419')).method,'none');assert.equal(calls,2);}
  finally{globalThis.fetch=original;}
});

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
