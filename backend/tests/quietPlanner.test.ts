import test from "node:test";
import assert from "node:assert/strict";
import { optimize, fits, blocksFor, weightedRating } from "../../web/src/lib/plan.js";
import { filterCourseSearch, indexLocalCourses } from "../../web/src/lib/courseSearch.js";
import { shouldStandDown } from "../../web/server/standby.js";
import { weekPlan } from "../../web/src/lib/week.js";
import { scheduleBlocksByDay } from "../../web/src/lib/schedule.js";
import type { SectionWithCourse } from "../../web/src/types/db.js";

function section(index:string,day:string,rating=3,start="1000",end="1120",numRatings=20) {
  return {term_year:2027,term_code:1,index_number:index,section_number:index,
    courses:{title:"Organic Chemistry",subject_description:"Chemistry",core_codes:["NS"],subject_code:"160",course_number:"307"},
    meeting_times:[{day,start,end,campus:"BUSCH"}],instructors:["MARTIN"],
    professorRating:{avg_rating:rating,num_ratings:numRatings,match_method:"exact",confidence:1}
  } as SectionWithCourse;
}

test("hybrid Genetics keeps its timed meetings and rejects Friday overlap with Orgo",()=>{
  const online = {day:"",start:"",end:"",campus:"ONLINE",building:"",room:""};
  const genetics = (day:string) => ({...section("15204","W"),meeting_times:[
    online,...section("15204","W",3,"1550","1710").meeting_times,
    ...section("15204",day,3,"1035","1130").meeting_times]});
  const orgo=section("13913","F",3,"1020","1140");
  const religion=section("16650","H",3,"1400","1520");
  const {plans}=optimize([[orgo],[religion],[genetics("F"), genetics("H")]],[],"days",0);
  assert.equal(plans.length,1);
  assert.deepEqual(plans[0].blocks.map(b=>b.day),["F","H","W","H"]);
  assert.equal(fits({...orgo,meeting_times:[...orgo.meeting_times,{...online,campus:"BUSCH"}]},[],0),false);
});

test("async-only sections survive planning and saving without blocking time or bypassing RMP",()=>{
  const online = {day:"",start:"",end:"",campus:"ONLINE",building:"",room:""};
  const s = {...section("25140","T",4),meeting_times:[online,online]};
  const fixed=blocksFor(section("1","T"));
  assert.ok(fits(s,fixed,60,4));
  assert.ok(!fits(s,fixed,60,4.5));
  assert.ok(!fits({...s,meeting_times:[{...online,start:"1030"}]},fixed,60));
  const plan=optimize([[s]],[],"late",40).plans[0];
  assert.ok(Number.isFinite(plan.score));
  const blocks=JSON.parse(JSON.stringify(plan.blocks));
  assert.equal(scheduleBlocksByDay(blocks).size,0);
  const preview=weekPlan(blocks);
  assert.equal(preview.online.length,1);
  assert.equal(preview.untimed,0);
  assert.equal(preview.days.size,0);
  const mixed=optimize([[s],[section("2","M")]],[],"days",60).plans[0];
  assert.equal(weekPlan(mixed.blocks).days.size,1);
  assert.equal(weekPlan(mixed.blocks).online.length,1);
});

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

test("a chosen replacement frees only its own slots, leaving the saved week intact",async()=>{
  const {retainedBlocks}=await import("../../web/src/lib/plan.js");
  const monday=section("1","M");
  const fixed=[...blocksFor(monday),{...blocksFor(section("2","W"))[0],courseKey:"119:116"}];
  assert.equal(fits(monday,fixed,0),false);
  const keep=retainedBlocks(fixed,[monday]);
  assert.equal(keep.length,1);
  assert.equal(fixed.length,2);
  assert.equal(optimize([[monday]],keep,"days",0).plans[0].blocks.length,2);
  assert.equal(optimize([[section("3","W")]],keep,"days",0).plans.length,0);
});

test("parallel sections cannot crowd a compatible week out of the first 48",()=>{
  const same=Array.from({length:60},(_,i)=>section(String(i),"M",5));
  const tue=section("61","T",3);
  const next=Array.from({length:62},(_,i)=>section(String(i+62),"M",4));
  const {plans}=optimize([[...same,tue],next],[],"rating",0);
  assert.equal(plans.length,1);
  assert.equal(plans[0].sections[0],tue);
  assert.equal(fits({...tue,meeting_times:tue.meeting_times.concat(tue.meeting_times)},[],0),false);
});

test("highest RMP weights sample size so 4.9 across 70 reviews beats 5.0 from 1 review",()=>{
  const oneReview = section("101","M",5.0,"1000","1120",1);
  const seventyReviews = section("102","T",4.9,"1000","1120",70);
  const fortyReviews = section("103","W",4.5,"1000","1120",40);
  const unrated = {...section("104","H",5.0,"1000","1120",0)};
  const lowConfidence = {...section("105","F",5.0,"1000","1120",100),
    professorRating:{avg_rating:5.0,num_ratings:100,match_method:"fuzzy",confidence:0.5}
  } as SectionWithCourse;

  assert.ok(weightedRating(seventyReviews) > weightedRating(oneReview));
  assert.ok(weightedRating(fortyReviews) > weightedRating(oneReview));
  assert.ok(weightedRating(oneReview) > weightedRating(unrated));
  assert.equal(weightedRating(unrated), 0);
  assert.equal(weightedRating(lowConfidence), 0);
  assert.equal(optimize([[oneReview, seventyReviews]],[],"rating",0).plans[0].sections[0], seventyReviews);
  assert.equal(optimize([[oneReview, fortyReviews]],[],"rating",0).plans[0].sections[0], fortyReviews);

  const sameFew = section("106","M",4.8,"1000","1120",3);
  const sameMany = section("107","T",4.8,"1000","1120",50);
  assert.equal(optimize([[sameFew, sameMany]],[],"rating",0).plans[0].sections[0], sameMany);
});
