import test from "node:test";
import assert from "node:assert/strict";
import { optimize, fits, blocksFor } from "../../web/src/lib/plan.js";
import { filterCourseSearch, indexLocalCourses } from "../../web/src/lib/courseSearch.js";
import { shouldStandDown } from "../../web/server/standby.js";
import type { SectionWithCourse } from "../../web/src/types/db.js";

function section(index:string,day:string,rating=3,start="1000",end="1120") {
  return {term_year:2027,term_code:1,index_number:index,section_number:index,
    courses:{title:"Organic Chemistry",subject_description:"Chemistry",core_codes:["NS"],subject_code:"160",course_number:"307"},
    meeting_times:[{day,start,end,campus:"BUSCH"}],instructors:["MARTIN"],
    professorRating:{avg_rating:rating,match_method:"exact",confidence:1}
  } as SectionWithCourse;
}

test("smart snipes check the entire meeting list, travel and rating",()=>{
  const s=section("1","M");
  const fixed=blocksFor(section("2","T"));
  const transfer = {...fixed[0],day:"M",campus:"COLLEGE AVENUE",start:"1200",end:"1320"};
  assert.ok(fits(s,[transfer],40));
  assert.ok(!fits(s,[transfer],45));
  assert.ok(!fits(s,[{...transfer,start:"1159"}],0));
  assert.ok(fits(s,fixed,0,3));
  assert.ok(!fits(s,fixed,0,4));
  assert.ok(!fits({...s,meeting_times:[]},[],0));
  assert.ok(!fits({...s,meeting_times:s.meeting_times.concat(section("3","T").meeting_times)},fixed,0));
  assert.ok(!fits(s,[{...fixed[0],day:"M",campus:"LIV",start:"1140",end:"1300"}],30));
});

test("planner prefers the selected goal without dropping a course or mixing terms",()=>{
  const a=section("1","M"), b=section("2","M",3,"1200","1310"), c=section("3","W",5);
  assert.equal(optimize([[a],[b,c]],[],"days",0).plans[0].sections[1],b);
  assert.equal(optimize([[a],[b,c]],[],"rating",0).plans[0].sections[1],c);
  assert.equal(optimize([[a,b]],[],"late",0).plans[0].sections[0],b);
  assert.equal(optimize([[a],[{...c,term_code:9}]],[],"days",0).plans.length,0);
  assert.equal(optimize([[a],[section("4","M")]],[],"days",0).plans.length,0);
  assert.equal(optimize([[a]],blocksFor(a),"days",0).plans.length,0);
});

test("indexed local results preserve original search behavior",async()=>{
  const a=section("1","T");
  const rows=[a,{...a,courses:{...a.courses,title:"Management II"},instructors:["GONZÁLEZ"]}];
  const queries=["orgo","mgmt","ii","ns","160:307","gonz","mart","chem","organix","CHEM 307"];
  const before=queries.map(q=>filterCourseSearch(rows,q));
  indexLocalCourses(rows,()=>true);
  await new Promise(r=>setTimeout(r,70));
  assert.deepEqual(queries.map(q=>filterCourseSearch(rows,q)),before);
});

test("backup runs unless a successful heartbeat check confirms health",async()=>{
  assert.ok(await shouldStandDown(async()=>({data:true,error:null})));
  for (const data of [false,null,undefined,"true"]) assert.equal(await shouldStandDown(async()=>({data,error:null})),false);
  assert.equal(await shouldStandDown(async()=>({data:true,error:"failure"})),false);
  assert.equal(await shouldStandDown(async()=>{throw Error("timeout")}),false);
});

test("Rutgers travel exceptions work in both directions, with stricter overrides",async()=>{
  const {travelConflict} = await import("../../web/src/lib/campus.js");
  for(const [a,b] of [["Busch","Livingston"],["College Ave","Downtown New Brunswick"]]){
    assert.equal(travelConflict(a,b,29),true);
    assert.equal(travelConflict(a,b,30),false);
    assert.equal(travelConflict(b,a,30),false);
    assert.equal(travelConflict(a,b,30,40),true);
  }
  assert.equal(travelConflict("College Ave","Douglass/Cook",39),true);
  assert.equal(travelConflict("College Ave","Douglass/Cook",40),false);
});
