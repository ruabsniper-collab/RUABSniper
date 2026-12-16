import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { matchSections, soleInstructor, mathLectures, listingLabel } from "../scripts/instructor-grades.mjs";
import { GRADE_SOURCE, summarizeGrades } from "../../web/src/lib/gradeHistory.js";
import { loadInstructors } from "../../web/src/lib/instructorHistory.js";

const course = "01:160:307", name = "HOVE, EMMANUEL";
test("single full instructor, exact listing and unambiguous section required",()=>{
  assert.equal(soleInstructor([name,name]),name);
  for (const group of [[],["STAFF"],["HOVE"],["HOVE, E."],["HOVE, E"],[name,"DOE, JANE"],[name,null]])
    assert.equal(soleInstructor(group), null);
  const rows = [{course,section:1}];
  const source = [[course,"01",[name]]];
  assert.equal(matchSections(rows,source).length,1);
  assert.deepEqual(matchSections(rows,[["11:160:307","01",[name]]]),[]);
  assert.deepEqual(matchSections(rows,[...source,...source]),[]);
  assert.deepEqual(matchSections([...rows,{course,section:"01"}],source),[]);
});
test("lecture ranges require matching schedule names and exclude recitation instructors",()=>{
  const code="01:640:152";
  const lectures=mathLectures(`<h2>01:640:152 - Calculus</h2><table><tr><th>Section</th><th>Instructor</th><th>Meeting Type</th></tr>
    <tr><td>H1-H3</td><td>Shtelen, Vladimir V</td><td>Lecture</td></tr>
    <tr><td>H1</td><td>Hou, Dennis</td><td>Recitation</td></tr></table>`);
  const rows=["H1","H2","H3"].map(section=>({course:code,section}));
  assert.deepEqual(matchSections(rows,[[code,"H1",["HOU, DENNIS","SHTELEN"]],[code,"H2",["HOU, DENNIS"]],[code,"H3",["SHTELEN, ANNA"]]],lectures),
    [{...rows[0],name:"SHTELEN, VLADIMIR"}]);
});
test("surname and shared listings stay distinct from individual identities",()=>{
  assert.equal(listingLabel(["HOVE"]), "HOVE");
  assert.equal(listingLabel(["HOVE","DOE, JANE","HOVE"]), "DOE, JANE + HOVE");
  assert.equal(listingLabel(["HOVE","STAFF"]), null);
  assert.equal(listingLabel(["HOVE, E."]), null);
});
test("every attributed grade is a subset of the same course, term and letter grade",()=>{
  const read = (file:string)=>JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
  const dir="../../web/public/data/instructors/2026-12-14-listings/";
  let grades=0, groups=0, courses=0;
  for (const file of readdirSync(new URL(dir,import.meta.url))) {
    const histories=read(dir+file);
    const base=read("../../web/public"+GRADE_SOURCE.dataPath+"/"+file);
    for (const code of Object.keys(histories)) {
      assert.match(code,/^01:/);
      courses++;
      const remaining = new Map<string,number[]>();
      for (const term of base[code]) {
        const counts=term.counts.slice(0,7); counts[6]+=term.counts[16];
        remaining.set(term.year+"-"+term.code,counts);
      }
      for (const name of Object.keys(histories[code])) {
        groups++;
        assert.equal(listingLabel(name.split(" + ")),name);
        for (const [key, counts] of Object.entries(histories[code][name]) as [string,number[]][]) {
          assert.equal(counts.length,7);
          assert.ok(counts.reduce((a,b)=>a+b,0)>=10);
          const left=remaining.get(key)!;
          counts.forEach((n,i)=>{ assert.ok(Number.isSafeInteger(n)&&n>=0); left[i]-=n; assert.ok(left[i]>=0); grades+=n; });
        }
      }
    }
  }
  assert.deepEqual([courses,groups,grades],[2108,8284,993239]);
});
test("instructor picker excludes unsupported listings and keeps course totals separate",async t=>{
  const stub=t.mock.method(globalThis,"fetch",async (url:string)=>new Response(readFileSync(new URL("../../web/public"+url,import.meta.url))));
  const signal=new AbortController().signal;
  assert.deepEqual(await loadInstructors("14:160:307",signal),{});
  assert.equal(stub.mock.calls.length,0);
  const calc = await loadInstructors("01:640:152",signal);
  assert.equal(summarizeGrades(calc["SHTELEN, VLADIMIR"]).letterGrades,150);
  assert.equal(calc["VASQUEZ, JENNIFER"],undefined);
  const result=await loadInstructors(course,signal);
  assert.equal(result[name].length,6);
  const stats=summarizeGrades(result[name]);
  assert.equal(stats.letterGrades,555);
  assert.equal(stats.withdrawals,null);
  assert.equal(stats.gpa?.toFixed(2),"2.16");
});

test("alias consolidation preserves each grade bucket by course and semester",async t=>{
  t.mock.method(globalThis,"fetch",async (url:string)=>new Response(readFileSync(new URL("../../web/public"+url,import.meta.url))));
  const dir = new URL("../../web/public/data/instructors/2026-12-14-listings/",import.meta.url);
  const signal = new AbortController().signal;
  let merged = 0;
  for (const f of readdirSync(dir)) {
    const raw = JSON.parse(readFileSync(new URL(f,dir),"utf8"));
    for (const course of Object.keys(raw)) {
      const history = await loadInstructors(course,signal);
      merged += Object.keys(raw[course]).length - Object.keys(history).length;
      const expected: Record<string,number[]> = {}, actual: Record<string,number[]> = {};
      function add(dest: Record<string,number[]>, term:string, counts:number[]) {
        dest[term] = counts.map((n,i)=>n+(dest[term]?.[i]??0));
      }
      for (const name in raw[course]) for (const term in raw[course][name]) add(expected,term,raw[course][name][term]);
      for (const terms of Object.values(history)) {
        assert.equal(new Set(terms.map(r=>r.year+"-"+r.code)).size,terms.length);
        for(const r of terms) add(actual,r.year+"-"+r.code,r.counts);
      }
      assert.deepEqual(actual,expected,course);
    }
  }
  console.log("Instructor entries consolidated", merged);
  const alba = await loadInstructors("01:750:205",signal);
  assert.ok(alba["ALBA, GABRIEL"]);
  assert.ok(!alba["ALBA, GABE"]);
  const chem = await loadInstructors("01:160:162",signal);
  assert.ok(chem["LANGOWSKI, BRYAN"]);
  assert.ok(!chem.LANGOWSKI);
  assert.ok(chem["GUERRA + LANGOWSKI, BRYAN"]);
});
