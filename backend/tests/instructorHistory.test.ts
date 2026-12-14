import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { matchSections, soleInstructor } from "../scripts/instructor-grades.mjs";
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
test("every attributed grade is a subset of the same course, term and letter grade",()=>{
  const read = (file:string)=>JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
  const dir="../../web/public/data/instructors/2026-12-14/";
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
        assert.equal(soleInstructor([name]),name);
        for (const [key, counts] of Object.entries(histories[code][name]) as [string,number[]][]) {
          assert.equal(counts.length,7);
          assert.ok(counts.reduce((a,b)=>a+b,0)>=10);
          const left=remaining.get(key)!;
          counts.forEach((n,i)=>{ assert.ok(Number.isSafeInteger(n)&&n>=0); left[i]-=n; assert.ok(left[i]>=0); grades+=n; });
        }
      }
    }
  }
  assert.deepEqual([courses,groups,grades],[1584,4273,510451]);
});
test("instructor picker excludes unsupported listings and keeps course totals separate",async t=>{
  const stub=t.mock.method(globalThis,"fetch",async (url:string)=>new Response(readFileSync(new URL("../../web/public"+url,import.meta.url))));
  const signal=new AbortController().signal;
  assert.deepEqual(await loadInstructors("14:160:307",signal),{});
  assert.equal(stub.mock.calls.length,0);
  const result=await loadInstructors(course,signal);
  assert.equal(result[name].length,6);
  const stats=summarizeGrades(result[name]);
  assert.equal(stats.letterGrades,555);
  assert.equal(stats.withdrawals,null);
  assert.equal(stats.gpa?.toFixed(2),"2.16");
});
