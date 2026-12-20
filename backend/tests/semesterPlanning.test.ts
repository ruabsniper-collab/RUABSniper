import test from "node:test";
import assert from "node:assert/strict";
import { groupByCourse, bulkRows, newMatches } from "../../web/src/lib/snipeGroups.js";
import { weekPlan } from "../../web/src/lib/week.js";
import type { SectionWithCourse } from "../../web/src/types/db.js";

const term = {year: 2027, code: 1};
const section = (i: number, open: boolean|null = false) => ({
  term_year: term.year, term_code: term.code, course_id: "orgo", index_number: String(13912 + i),
  courses: {subject_code: "160", course_number: "307", course_string: "01:160:307", title: "Organic Chemistry"},
  meeting_times: [{day: "T", campus: "BUSCH", start: "1020", end: "1140"}], open,
}) as SectionWithCourse;
const block = {day: "T", label: "Writing", id: "1", campus: "BUSCH", start: "1000", end: "1120"};

test("bulk selection spans pages, excludes other semesters and existing or duplicate snipes", () => {
  const rows = Array.from({length: 230}, (_,i) => section(i));
  const matches = newMatches([...rows, section(200), {...section(300),term_year:2026},
    {...section(301),term_code:9}], new Map([["13912","watch-1"]]), term);
  assert.equal(matches.length,229);
  assert.deepEqual(matches, rows.slice(1));
});

test("bulk seeding honors current live status and does not fire an opening on creation", () => {
  const ids = ["13913","13913","13914"];
  const live = new Set(["13914"]);
  const inserted = bulkRows(term, "test", ids, "all", live, "now");
  assert.deepEqual(inserted.map(r => [r.index_number, r.last_status, r.notified_at]),
    [["13913",false,null],["13914",true,"now"]]);
  assert.deepEqual(bulkRows(term,"test",ids,"open",live,"now"),inserted.slice(1));
  assert.deepEqual(bulkRows(term,"test",ids,"closed",live,"now"),inserted.slice(0,1));
});

test("course grouping keeps terms, listing titles and unknown sections separate", () => {
  const alias = section(2);
  alias.courses.title = "Cross listing";
  const rows = [section(0,true),alias,{...section(1),term_code:9},section(2,null),null,null,section(3)];
  const groups = groupByCourse(rows, row => row);
  assert.equal(groups.length,5);
  assert.equal(groups[0].open,1);
  assert.equal(groups[0].unknown,1);
  assert.deepEqual(groups[0].rows,[rows[0],rows[3],rows[6]]);
  assert.equal(groups[1].first,alias);
});

test("weekly preview separates overlaps but reuses the full width for adjacent meetings", () => {
  const blocks = [block,{...block,id:"2",start:"1140",end:"1205"},{...block,id:"3",courseKey:"160:307"}];
  const before = structuredClone(blocks);
  const plan = weekPlan(blocks,section(0));
  assert.deepEqual(plan.days.get("T")!.map(r => [r.lane,r.width,r.conflict]),[[0,2,true],[1,2,true],[0,1,false]]);
  assert.equal(plan.replaced,true);
  assert.deepEqual(plan.alerts,["Tue · Overlaps Writing"]);
  assert.deepEqual(blocks,before);
});

test("weekly travel warnings respect campus, buffer and online classes", () => {
  const early = {...block,start:"0830",end:"0950",campus:"College Avenue"};
  assert.match(weekPlan([early],section(0)).alerts[0],/30 min between campuses/);
  assert.deepEqual(weekPlan([{...early,end:"0940"}],section(0)).alerts,[]);
  assert.equal(weekPlan([{...early,end:"0941"}],section(0)).alerts.length,1);
  for (const campus of ["Busch","ONLINE",undefined]) {
    assert.deepEqual(weekPlan([{...early,campus}],section(0)).alerts,[]);
  }
});

test("weekends, late meetings, missing times and asynchronous sections are represented explicitly", () => {
  const rows = [{...block,day:"U",start:"2030",end:"2210"},{...block,start:"1160"}];
  const asyncSection = section(1);
  Object.assign(asyncSection.meeting_times[0],{day:null,start:null,end:null,campus:"ONLINE"});
  const plan = weekPlan(rows,asyncSection);
  assert.equal(plan.last,23);
  assert.deepEqual(plan.weekdays,["M","T","W","H","F","U"]);
  assert.equal(plan.untimed,1);
  assert.equal(plan.asyncOnly,true);
  assert.equal(weekPlan([],{...section(2),meeting_times:[]}).untimed,1);
});
