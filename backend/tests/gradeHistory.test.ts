import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { GRADE_SOURCE, getGradeHistory, gradeCourseCode, gradeRecordKey, gradeRecordLabel, gradeSourcesFor, summarizeGrades, type GradeTerm } from "../../web/src/lib/gradeHistory.js";
import { mergeCourseListings } from "../lib/courseListings.js";
import { filterAndSortByGpa, loadGradeSummaries, type GradeSummaries } from "../../web/src/lib/gradeSummaries.js";
import type { SectionWithCourse } from "../../web/src/types/db.js";
import { expandGradePeriod } from "../../web/src/lib/gradeHistory.js";
import breakdowns from "../../web/src/data/semester-breakdowns.json" with {type:"json"};

test("verified semester tables replace each combined record once and preserve all grade buckets", () => {
  for (const [code, rows] of Object.entries(breakdowns)) {
    const asset = "../../web/public" + GRADE_SOURCE.dataPath + "/" + code.split(":")[1] + ".json";
    const original: GradeTerm[] = JSON.parse(readFileSync(new URL(asset,import.meta.url),"utf8"))[code];
    const terms = expandGradePeriod(original,rows);
    assert.equal(terms.length, original.length - 1 + rows.length,code);
    assert.ok(terms.every(t=>!t.period),code);
    const recalculated = summarizeGrades(terms);
    const previous = summarizeGrades(original);
    assert.equal(recalculated.letterGrades, previous.letterGrades, code);
    assert.equal(recalculated.gpa, previous.gpa, code);
    assert.deepEqual(recalculated.distribution, previous.distribution, code);
    assert.equal(new Set(terms.map(gradeRecordKey)).size,terms.length);
    assert.deepEqual(terms.filter(t=>t.year===2026),original.filter(t=>t.year===2026));
    const changed = structuredClone(rows);
    changed[0][2]++;
    for (const bad of [changed,rows.slice(1),[...rows,rows[0]],[[2026,1,...rows[0].slice(2)],...rows.slice(1)]])
      assert.equal(expandGradePeriod(original,bad),original);
  }
});

test("the Education history preserves the published term and unknown outcomes", async t => {
  t.mock.method(globalThis, "fetch", async (url: string) => new Response(readFileSync(new URL("../../web/public" + url, import.meta.url))));
  const history = await getGradeHistory("15:291:518");
  assert.ok(history);
  assert.deepEqual(history.terms.map(gradeRecordLabel), ["Fall 2025"]);
  const summary = summarizeGrades(history.terms);
  assert.equal(summary.letterGrades, 17);
  assert.equal(summary.gpa, 67.5 / 17);
  assert.equal(summary.reportedGrades, 19);
  assert.equal(summary.otherGrades, 2);
  assert.equal(summary.withdrawals, null);
  assert.equal(await getGradeHistory("15:291:530"), null);

  const original: GradeTerm[] = JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/291.json`, import.meta.url), "utf8"))["15:291:518"];
  const badTotal = [[...breakdowns["15:291:518"][0].slice(0, 9), 16]];
  assert.equal(expandGradePeriod(original, badTotal), original);
});

test("Theater Appreciation exposes eleven actual semesters including Spring 2026",async t=>{
  t.mock.method(globalThis,"fetch",async (url:string)=>new Response(readFileSync(new URL("../../web/public"+url,import.meta.url))));
  const history = await getGradeHistory("07:965:211");
  assert.ok(history);
  assert.equal(history.terms.length,11);
  assert.equal(gradeRecordLabel(history.terms[0]),"Spring 2026");
  assert.equal(gradeRecordLabel(history.terms[1]),"Fall 2025");
  assert.equal(gradeRecordLabel(history.terms[10]),"Spring 2021");
  assert.equal(summarizeGrades(history.terms).letterGrades,9036);
  assert.equal(summarizeGrades([history.terms[1]]).withdrawals,null);
  assert.equal(summarizeGrades([history.terms[0]]).withdrawals,10);
});

const term = (counts: Record<string, number>): GradeTerm => ({ year: 2025, code: 9, sections: 1,
  counts: GRADE_SOURCE.grades.map(grade => counts[grade] ?? 0) });

test("grade statistics weight released counts with Rutgers' plus-grade scale and exclude non-GPA marks", () => {
  const summary = summarizeGrades([term({ A: 2, "B+": 2, "C+": 2, F: 1, XF: 1, W: 2, PA: 5 })]);
  assert.equal(summary.letterGrades, 8);
  assert.equal(summary.reportedGrades, 15);
  assert.equal(summary.gpa, 2.5);
  assert.equal(summary.aRate, 0.25);
  assert.equal(summary.otherGrades, 7);
  assert.equal(summary.withdrawals, 2);
  assert.deepEqual(summary.distribution.find(row => row.grade === "F"), { grade: "F", count: 2, percent: 0.25 });
  assert.equal(summary.distribution.reduce((sum, row) => sum + row.percent, 0), 1);
  assert.equal(summarizeGrades([term({ PA: 20, W: 3 })]).gpa, null);
  assert.equal(summarizeGrades([]).aRate, null);
  const weighted = summarizeGrades([term({ A: 1 }), term({ F: 9 })]);
  assert.equal(weighted.gpa, 0.4, "A small high-GPA section does not receive equal weight to a large section");
});

test("exact school, subject, and course identifiers prevent grade histories leaking across listings", () => {
  assert.equal(gradeCourseCode({ course_string: "01:160:307", subject_code: "160", course_number: "307" }), "01:160:307");
  assert.equal(gradeCourseCode({ course_string: "11:160:307", subject_code: "160", course_number: "307" }), "11:160:307");
  assert.equal(gradeCourseCode({ subject_code: "160", course_number: "307" }), null, "School 01 cannot be guessed");
  assert.equal(gradeCourseCode({ course_string: "01:160:308", subject_code: "160", course_number: "307" }), null);
  const merged = mergeCourseListings([
    { title: "Lecture", subject: "750", courseNumber: "203", courseString: "01:750:203", sections: [{ index: "11111" }] },
    { title: "Lab", subject: "750", courseNumber: "203", courseString: "11:750:203", sections: [{ index: "22222" }] },
  ]);
  assert.equal(merged[0].section_listings["22222"].course_string, "11:750:203");
});

test("exported dataset reconciles every released grade column and contains unique course-term groups", () => {
  const directory = new URL(`../../web/public${GRADE_SOURCE.dataPath}/`, import.meta.url);
  assert.equal(readdirSync(directory).filter(file => file !== "summaries.json").length, GRADE_SOURCE.subjects.length);
  const summaries = JSON.parse(readFileSync(new URL("summaries.json", directory), "utf8")) as GradeSummaries;
  const totals = GRADE_SOURCE.grades.map(() => 0);
  let courses = 0, sourceRows = 0, supplementalRows = 0;
  const supplementalTotals = GRADE_SOURCE.grades.map(() => 0);
  let unknownOutcomes = 0;
  for (const subject of GRADE_SOURCE.subjects) {
    const histories = JSON.parse(readFileSync(new URL(`${subject}.json`, directory), "utf8")) as Record<string, GradeTerm[]>;
    for (const [code, terms] of Object.entries(histories)) {
      const stats = summarizeGrades(terms);
      assert.equal(summaries[code][1], stats.letterGrades);
      if (stats.gpa === null) assert.equal(summaries[code][0], null);
      else assert.ok(Math.abs(summaries[code][0]! - stats.gpa) < 1e-12, `Summary GPA reconciles for ${code}`);
      courses++;
      assert.match(code, new RegExp(`^\\d{2}:${subject}:\\d{3}$`));
      assert.ok(GRADE_SOURCE.units.includes(code.slice(0, 2)));
      assert.equal(new Set(terms.map(term => `${term.year}-${term.code}`)).size, terms.length);
      for (const term of terms) {
        unknownOutcomes += term.unclassifiedOtherGrades ?? 0;
        sourceRows += term.sections ?? 0;
        if (term.sourceId === "nb2026") {
          supplementalRows++;
          assert.equal(term.sections, null, "A course aggregate must not pretend to be a counted section");
          assert.equal(term.year, 2026); assert.equal(term.code, 1);
          term.counts.forEach((count, i) => { supplementalTotals[i] += count; });
        }
        assert.equal(term.counts.length, totals.length);
        assert.ok(term.counts.every(count => Number.isSafeInteger(count) && count >= 0));
        term.counts.forEach((count, i) => { totals[i] += count; });
      }
    }
  }
  assert.equal(courses, GRADE_SOURCE.courses);
  assert.equal(sourceRows, 43532);
  assert.equal(supplementalRows, 2605);
  assert.ok(GRADE_SOURCE.units.length >= 22);
  assert.deepEqual(supplementalTotals, [69123,12603,15113,4649,4746,1896,2346,0,84,71,6616,2906,0,0,49,2266,0,209,329,5]);
  assert.deepEqual(totals, GRADE_SOURCE.gradeTotals);
  assert.equal(unknownOutcomes, GRADE_SOURCE.unclassifiedOtherGrades);
  assert.equal(unknownOutcomes, 953);
});

test("every original SAS course-semester is unchanged and overlapping releases are never double-counted", () => {
  const legacy = new URL("../../web/public/data/grades/2026-08-03/", import.meta.url);
  const combined = new URL(`../../web/public${GRADE_SOURCE.dataPath}/`, import.meta.url);
  let checked = 0;
  for (const file of readdirSync(legacy).filter(file => file !== "summaries.json")) {
    const original = JSON.parse(readFileSync(new URL(file, legacy), "utf8")) as Record<string, GradeTerm[]>;
    const current = JSON.parse(readFileSync(new URL(file, combined), "utf8")) as Record<string, GradeTerm[]>;
    for (const [code, terms] of Object.entries(original)) {
      assert.equal(current[code].length, terms.length);
      for (const term of terms) {
        const same = current[code].find(row => row.year === term.year && row.code === term.code)!;
        assert.deepEqual(same.counts, [...term.counts, 0, 0]);
        assert.equal(same.sections, term.sections); assert.equal(same.sourceId, "sas"); checked++;
      }
    }
  }
  assert.ok(checked > 3000);
  const supplement = GRADE_SOURCE.sources.find(source => source.id === "nb2026")!;
  assert.equal(supplement.overlappingRowsSkipped, 1230);
  assert.equal(supplement.overlappingRowsWithDifferentCounts, 22);
  assert.equal(supplement.sourceRows, supplement.importedRows! + supplement.overlappingRowsSkipped! + supplement.emptyUnmatchedRowsSkipped!);
});

test("SEBS, Business and Engineering grades use exact school IDs and the correct published counts", () => {
  const load = (subject: string, code: string) => (JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/${subject}.json`, import.meta.url), "utf8")) as Record<string, GradeTerm[]>)[code];
  const mentoring = load("015", "11:015:112");
  assert.equal(mentoring.length, 6);
  const stats = summarizeGrades(mentoring.filter(t => t.sourceId === "nb2026"));
  assert.equal(stats.reportedGrades, 77); assert.equal(stats.letterGrades, 73); assert.equal(stats.withdrawals, 4);
  assert.ok(Math.abs(stats.gpa! - 230.5 / 73) < 1e-12);
  assert.equal(stats.distribution.find(row => row.grade === "A")!.count, 40);
  assert.equal(gradeSourcesFor(mentoring)[0].id, "nb2026");
  assert.equal(load("015", "01:015:112"), undefined, "Never substitute a different school's history");
  assert.equal(summarizeGrades(load("010", "33:010:272").filter(t => t.sourceId === "nb2026")).letterGrades, 1245);
  assert.ok(Math.abs(summarizeGrades(load("440", "14:440:221").filter(t => t.sourceId === "nb2026")).gpa! - 2.7702366127023663) < 1e-12);
  assert.equal(summarizeGrades([term({ IN: 10, PIN: 4, A: 1 })]).gpa, 4, "Incomplete marks are not failed letter grades");
});

test("additional histories preserve every previous record and add only disjoint exact course terms", () => {
  const previous = new URL('../../web/public/data/grades/2026-12-02/', import.meta.url);
  const current = new URL(`../../web/public${GRADE_SOURCE.dataPath}/`, import.meta.url);
  let additionalTerms = 0, additionalLetters = 0, additionalOutcomes = 0;
  for (const subject of GRADE_SOURCE.subjects) {
    if (!existsSync(new URL(`${subject}.json`,previous))) continue;
    const before = JSON.parse(readFileSync(new URL(`${subject}.json`,previous),'utf8')) as Record<string, GradeTerm[]>;
    const after = JSON.parse(readFileSync(new URL(`${subject}.json`,current),'utf8')) as Record<string, GradeTerm[]>;
    assert.ok(Object.keys(before).every(code=>code in after));
    for (const [code,terms] of Object.entries(before)) {
      for (const term of terms) assert.deepEqual(after[code].find(t=>t.year===term.year&&t.code===term.code),term);
      for (const term of after[code].filter(t=>t.sourceId==='mcg2026')) {
        assert.ok(['11:015:112','33:010:272'].includes(code));
        assert.equal(term.sections,null);
        assert.ok(!terms.some(t=>t.year===term.year&&t.code===term.code));
        const summary=summarizeGrades([term]); additionalTerms++;additionalLetters+=summary.letterGrades;additionalOutcomes+=summary.reportedGrades!;
      }
    }
  }
  assert.equal(additionalTerms,15);assert.equal(additionalLetters,11109);assert.equal(additionalOutcomes,12077);
  const load=(subject:string,code:string)=> (JSON.parse(readFileSync(new URL(`${subject}.json`,current),'utf8')) as Record<string,GradeTerm[]>)[code];
  const mentoring=summarizeGrades(load('015','11:015:112'));
  assert.equal(mentoring.letterGrades,1137); assert.equal(mentoring.withdrawals,19); assert.equal(mentoring.reportedGrades,1156);
  assert.ok(Math.abs(mentoring.gpa!-3.6103781882145998)<1e-12);
  const accounting=summarizeGrades(load('010','33:010:272'));
  assert.equal(accounting.letterGrades,11290);assert.equal(accounting.withdrawals,null,'Unknown non-letter breakdown must not become a made-up withdrawal count');
  assert.ok(Math.abs(accounting.gpa!-2.5352967227635075)<1e-12);
  assert.equal(load('010','33:010:272').length,11);
});

test("Engineering adds 109405 disjoint letter grades while preserving the complete previous release", () => {
  const snapshot=JSON.parse(readFileSync(new URL('../data/engineering-grades-2026-12-06.json',import.meta.url),'utf8')) as {
    courses:[string,string,number[]][]; gradeOrder:string[]; period:NonNullable<GradeTerm['period']> };
  const current=new URL(`../../web/public${GRADE_SOURCE.dataPath}/`,import.meta.url);
  const previous=new URL('../../web/public/data/grades/2026-12-06/',import.meta.url);
  let added=0,newCourses=0,checked=0;
  for(const subject of GRADE_SOURCE.subjects){
    if (!existsSync(new URL(`${subject}.json`,previous))) continue;
    const before=JSON.parse(readFileSync(new URL(`${subject}.json`,previous),'utf8')) as Record<string,GradeTerm[]>;
    const after=JSON.parse(readFileSync(new URL(`${subject}.json`,current),'utf8')) as Record<string,GradeTerm[]>;
    for(const [code,terms] of Object.entries(before)){
      assert.deepEqual(after[code].filter(t=>!['mcgEngineering2026','mcgFinance2026','mcgAllSchools2026'].includes(t.sourceId??'')),terms,`All previous records preserved for ${code}`);
      checked++;
    }
    for(const code of Object.keys(after)) if(!(code in before)&&code.startsWith('14:')&&after[code].some(t=>t.sourceId==='mcgEngineering2026'))newCourses++;
  }
  for(const [code,,counts] of snapshot.courses){
    const after=JSON.parse(readFileSync(new URL(`${code.split(':')[1]}.json`,current),'utf8')) as Record<string,GradeTerm[]>;
    const records=after[code]; const period=records.filter(t=>t.sourceId==='mcgEngineering2026');
    assert.equal(period.length,1);assert.deepEqual(period[0].period,snapshot.period);assert.equal(period[0].sections,null);
    assert.equal(period[0].nonLetterGradesComplete,false);
    assert.deepEqual(snapshot.gradeOrder.map(g=>period[0].counts[GRADE_SOURCE.grades.indexOf(g)]),counts);
    assert.ok(records.filter(t=>t!==period[0]).every(t=>t.year*10+t.code>20259),'No overlapping semester is added to the combined period');
    const stats=summarizeGrades(period);added+=stats.letterGrades;
    assert.equal(stats.reportedGrades,null);assert.equal(stats.otherGrades,null);assert.equal(stats.withdrawals,null);
    assert.equal(gradeRecordLabel(period[0]),'2021–2025 combined');
    assert.equal(gradeRecordKey(period[0]),'period:2021-1:2025-9');
    assert.notEqual(gradeRecordKey(period[0]),gradeRecordKey({...period[0],period:undefined}));
  }
  assert.equal(checked,5753);assert.equal(newCourses,119);assert.equal(snapshot.courses.length,273);assert.equal(added,109405);
  const em=(JSON.parse(readFileSync(new URL('332.json',current),'utf8')) as Record<string,GradeTerm[]>)['14:332:382'];
  assert.equal(summarizeGrades(em).letterGrades,172);
  assert.equal(summarizeGrades(em.filter(t=>t.sourceId==='nb2026')).letterGrades,32);
  assert.ok(Math.abs(summarizeGrades(em).gpa!-584.5/172)<1e-12);
  assert.equal(gradeRecordLabel(em[0]),'Spring 2026');
});

test("the loader rejects an Engineering aggregate mislabeled as a semester and accepts its honest period", async () => {
  const originalFetch=globalThis.fetch;
  const histories=JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/332.json`,import.meta.url),'utf8')) as Record<string,GradeTerm[]>;
  const period=histories['14:332:382'].find(t=>t.period)!;
  try{
    for(const invalid of [{...period,period:undefined},{...period,nonLetterGradesComplete:undefined},{...period,sourceId:'sas'},
      {...period,period:{from:{year:2026,code:1},to:{year:2025,code:9}}}]){
      globalThis.fetch=async()=>new Response(JSON.stringify({'14:332:382':[invalid]}));
      await assert.rejects(getGradeHistory('14:332:382'),/Invalid grade history/);
    }
    globalThis.fetch=async()=>new Response(JSON.stringify(histories));
    const history=await getGradeHistory('14:332:382');
    assert.equal(history?.terms.length,2);assert.equal(summarizeGrades(history!.terms).letterGrades,172);
  }finally{globalThis.fetch=originalFetch;}
});

test("Finance adds exactly 27602 non-overlapping letter grades and preserves every Engineering-release record", () => {
  const snapshot=JSON.parse(readFileSync(new URL('../data/finance-grades-2026-12-06.json',import.meta.url),'utf8')) as {
    courses:[string,string,number[]][]; gradeOrder:string[]; period:NonNullable<GradeTerm['period']> };
  const previous=new URL('../../web/public/data/grades/2026-12-06-engineering/',import.meta.url);
  const current=new URL(`../../web/public${GRADE_SOURCE.dataPath}/`,import.meta.url);
  const expected=new Map(snapshot.courses.map(([code,,counts])=>[code,counts]));
  let checked=0, added=0, newCourses=0, addedLetters=0;
  for(const subject of GRADE_SOURCE.subjects){
    if (!existsSync(new URL(`${subject}.json`,previous))) continue;
    const before=JSON.parse(readFileSync(new URL(`${subject}.json`,previous),'utf8')) as Record<string,GradeTerm[]>;
    const after=JSON.parse(readFileSync(new URL(`${subject}.json`,current),'utf8')) as Record<string,GradeTerm[]>;
    for(const [code,terms] of Object.entries(before)){
      assert.deepEqual(after[code].filter(t=>!['mcgFinance2026','mcgAllSchools2026'].includes(t.sourceId??'')),terms,`Previous records unchanged for ${code}`);checked++;
    }
    for(const [code,records] of Object.entries(after)){
      if(!(code in before)&&records.some(t=>t.sourceId==='mcgFinance2026')){assert.match(code,/^33:390:\d{3}$/);assert.ok(expected.has(code));newCourses++;}
      const imported=records.filter(t=>t.sourceId==='mcgFinance2026');
      if(!expected.has(code)){assert.equal(imported.length,0);continue;}
      assert.equal(imported.length,1);added++;
      const record=imported[0];
      assert.deepEqual(record.period,snapshot.period);assert.equal(record.sections,null);assert.equal(record.nonLetterGradesComplete,false);
      assert.deepEqual(snapshot.gradeOrder.map(g=>record.counts[GRADE_SOURCE.grades.indexOf(g)]),expected.get(code));
      assert.ok(records.filter(t=>t!==record).every(t=>t.year*10+t.code>20259));
      assert.equal(gradeRecordLabel(record),'2021–2025 combined');
      const stats=summarizeGrades([record]);addedLetters+=stats.letterGrades;
      assert.equal(stats.reportedGrades,null);assert.equal(stats.withdrawals,null);
    }
  }
  assert.equal(checked,5872);assert.equal(newCourses,6);assert.equal(added,26);assert.equal(addedLetters,27602);
  const finance=JSON.parse(readFileSync(new URL('390.json',current),'utf8')) as Record<string,GradeTerm[]>;
  for(const [code,count,points] of [['33:390:300',5936,18662.5],['33:390:400',3345,10802],['33:390:420',2874,9420]] as const){
    const stats=summarizeGrades(finance[code]);
    assert.equal(stats.letterGrades,count);assert.ok(Math.abs(stats.gpa!-points/count)<1e-12,code);
    assert.equal(finance[code].length,2);assert.equal(gradeRecordLabel(finance[code][0]),'Spring 2026');
  }
  assert.equal(finance['01:390:300'],undefined,'Never substitute a different school');
  assert.equal(finance['33:390:310'].length,1,'Missing Spring 2026 records are not invented');
});

test("the loader accepts Finance periods and rejects records with missing or false period metadata", async () => {
  const originalFetch=globalThis.fetch;
  const histories=JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/390.json`,import.meta.url),'utf8')) as Record<string,GradeTerm[]>;
  const record=histories['33:390:300'].find(t=>t.sourceId==='mcgFinance2026')!;
  try{
    for(const invalid of [{...record,period:undefined},{...record,nonLetterGradesComplete:undefined},
      {...record,period:{from:{year:2026,code:1},to:{year:2025,code:9}}}]){
      globalThis.fetch=async()=>new Response(JSON.stringify({'33:390:300':[invalid]}));
      await assert.rejects(getGradeHistory('33:390:300'),/Invalid grade history/);
    }
    globalThis.fetch=async()=>new Response(JSON.stringify(histories));
    const history=await getGradeHistory('33:390:300');
    assert.equal(history?.terms.length,2);assert.equal(summarizeGrades(history!.terms).letterGrades,5936);
  }finally{globalThis.fetch=originalFetch;}
});

test("the all-school release preserves every Finance-release record and imports only disjoint exact identities", () => {
  const snapshot=JSON.parse(readFileSync(new URL('../data/all-school-grades-2026-12-06.json',import.meta.url),'utf8')) as {
    courses:[string,number[]][];gradeOrder:string[];expectedCourses:number;expectedLetterGrades:number;period:NonNullable<GradeTerm['period']> };
  const previous=new URL('../../web/public/data/grades/2026-12-06-finance/',import.meta.url);
  const current=new URL(`../../web/public${GRADE_SOURCE.dataPath}/`,import.meta.url);
  const expected=new Map(snapshot.courses);
  let preserved=0, added=0, letters=0, newCourses=0;
  const units=new Set<string>();
  for(const subject of GRADE_SOURCE.subjects){
    const before=(existsSync(new URL(`${subject}.json`,previous))?JSON.parse(readFileSync(new URL(`${subject}.json`,previous),'utf8')):{}) as Record<string,GradeTerm[]>;
    const after=JSON.parse(readFileSync(new URL(`${subject}.json`,current),'utf8')) as Record<string,GradeTerm[]>;
    for(const [code,terms] of Object.entries(before)){
      assert.deepEqual(after[code].filter(t=>t.sourceId!=='mcgAllSchools2026'),terms,`Complete prior history retained for ${code}`);preserved++;
    }
    for(const [code,terms] of Object.entries(after)){
      units.add(code.slice(0,2));
      const imported=terms.filter(t=>t.sourceId==='mcgAllSchools2026');
      if(!expected.has(code)){assert.equal(imported.length,0);continue;}
      assert.equal(imported.length,1);added++;
      if(!(code in before))newCourses++;
      const row=imported[0];assert.deepEqual(row.period,snapshot.period);
      assert.equal(row.sections,null);assert.equal(row.nonLetterGradesComplete,false);
      assert.deepEqual(snapshot.gradeOrder.map(g=>row.counts[GRADE_SOURCE.grades.indexOf(g)]),expected.get(code));
      assert.ok(terms.filter(t=>t!==row).every(t=>{
        const from=t.period?t.period.from.year*10+t.period.from.code:t.year*10+t.code;
        const to=t.period?t.period.to.year*10+t.period.to.code:t.year*10+t.code;
        return from>20259||to<20211;
      }),`No intersecting term or period for ${code}`);
      const stats=summarizeGrades([row]);letters+=stats.letterGrades;
      assert.equal(stats.reportedGrades,null);assert.equal(stats.otherGrades,null);assert.equal(stats.withdrawals,null);
      assert.equal(gradeRecordLabel(row),'2021–2025 combined');
    }
  }
  assert.equal(preserved,5878);assert.equal(added,snapshot.expectedCourses);assert.equal(letters,snapshot.expectedLetterGrades);
  assert.equal(GRADE_SOURCE.courses,5878+newCourses);assert.deepEqual([...units].sort(),GRADE_SOURCE.units);
  const source=GRADE_SOURCE.sources.find(s=>s.id==='mcgAllSchools2026')!;
  assert.equal(source.importedRows,added);assert.equal(source.importedLetterGrades,letters);assert.equal(source.newCourses,newCourses);
  for(const code of ['04:189:101','07:080:431','10:832:201','11:015:113','13:830:300','30:715:307','31:725:515','33:010:275','37:533:317','77:705:255'])assert.ok(expected.has(code),`Verified school example included: ${code}`);
  for(const [code,count] of [['04:189:101',8071],['07:080:431',15155],['10:832:201',3574],['11:015:113',547],
    ['30:715:307',1038],['31:725:515',973],['33:010:275',4030],['37:533:317',3705],['77:705:255',680]] as const){
    assert.equal(expected.get(code)!.reduce((a,b)=>a+b,0),count,`Matches the independently checked school-audit chart for ${code}`);
  }
});

test("the loader accepts new-school periods and rejects invented semester or outcome metadata", async () => {
  const originalFetch=globalThis.fetch;
  const histories=JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/830.json`,import.meta.url),'utf8')) as Record<string,GradeTerm[]>;
  const record=histories['13:830:300'].find(t=>t.sourceId==='mcgAllSchools2026')!;
  try{
    for(const invalid of [{...record,period:undefined},{...record,nonLetterGradesComplete:undefined},
      {...record,sections:1},{...record,year:2026},{...record,sourceId:'unknown'}]){
      globalThis.fetch=async()=>new Response(JSON.stringify({'13:830:300':[invalid]}));
      await assert.rejects(getGradeHistory('13:830:300'),/Invalid grade history/);
    }
    globalThis.fetch=async()=>new Response(JSON.stringify(histories));
    const history=await getGradeHistory('13:830:300');
    assert.ok(history);assert.equal(summarizeGrades(history.terms.filter(t=>t.sourceId==='mcgAllSchools2026')).letterGrades,3528);
    assert.equal(await getGradeHistory('13:830:999'),null,'An unsupported course does not inherit another listing');
  }finally{globalThis.fetch=originalFetch;}
});

test("GPA filters exclude missing history and sorting keeps it last without changing the original list", () => {
  const section = (id: string, code: string | null) => ({ id, courses: { course_string: code, subject_code: "119", course_number: "101" } }) as SectionWithCourse;
  const rows = [section("missing", null), section("low", "01:119:101"), section("other-school", "11:119:101"),
    { ...section("high", "01:119:102"), courses: { course_string: "01:119:102", subject_code: "119", course_number: "102" } } as SectionWithCourse];
  const summaries: GradeSummaries = { "01:119:101": [2.5, 200], "01:119:102": [3.8, 100] };
  assert.deepEqual(filterAndSortByGpa(rows, summaries, 3).map(row => row.id), ["high"]);
  assert.deepEqual(filterAndSortByGpa(rows, summaries, undefined, true).map(row => row.id), ["high", "low", "missing", "other-school"]);
  assert.equal(rows[0].id, "missing");
});

test("the history loader accepts course aggregates with unclassified non-letter outcomes", async () => {
  const originalFetch=globalThis.fetch;
  const history=JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/010.json`,import.meta.url),'utf8'));
  globalThis.fetch=async input=>{
    assert.equal(String(input),`${GRADE_SOURCE.dataPath}/010.json`);
    return new Response(JSON.stringify(history));
  };
  try {
    const accounting=await getGradeHistory('33:010:272');
    assert.equal(accounting?.terms.length,11);
    assert.equal(summarizeGrades(accounting!.terms).letterGrades,11290);
    assert.equal(summarizeGrades(accounting!.terms).withdrawals,null);
  } finally { globalThis.fetch=originalFetch; }
});

test("all card badges share one summary request and a failed request remains retryable", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async input => {
    requests++;
    assert.equal(String(input), `${GRADE_SOURCE.dataPath}/summaries.json`);
    if (requests === 1) return new Response("offline", { status: 503 });
    return new Response(JSON.stringify({ "01:160:307": [2.4341226472374013, 8235] }));
  };
  try {
    await assert.rejects(loadGradeSummaries(), /Couldn't load/);
    const values = await Promise.all(Array.from({ length: 40 }, () => loadGradeSummaries()));
    assert.equal(requests, 2);
    assert.ok(values.every(value => value === values[0]));
  } finally { globalThis.fetch = originalFetch; }
});

test("grade loading supports missing coverage, retries failures, and caches successful per-subject data", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  const history = JSON.parse(readFileSync(new URL(`../../web/public${GRADE_SOURCE.dataPath}/160.json`, import.meta.url), "utf8"));
  globalThis.fetch = async input => {
    requests++;
    assert.equal(String(input), `${GRADE_SOURCE.dataPath}/160.json`);
    return requests === 1 ? new Response("offline", { status: 503 }) : new Response(JSON.stringify(history));
  };
  try {
    assert.equal(await getGradeHistory("99:160:307"), null);
    assert.equal(await getGradeHistory("01:999:999"), null);
    assert.equal(await getGradeHistory("../other"), null);
    assert.equal(requests, 0);
    await assert.rejects(getGradeHistory("01:160:307"), /Couldn't load/);
    const cancelled = new AbortController();
    const concurrent = getGradeHistory("01:160:161", cancelled.signal);
    cancelled.abort();
    const [organic] = await Promise.all([getGradeHistory("01:160:307"), assert.rejects(concurrent, /abort/i)]);
    assert.ok(organic?.terms.length);
    assert.equal(organic.courseCode, "01:160:307");
    const all = summarizeGrades(organic.terms);
    assert.equal(all.letterGrades, 8235, "Reconciles to a separate calculation from the source workbook");
    assert.ok(Math.abs(all.gpa! - 2.4341226472374013) < 1e-12);
    const latest = summarizeGrades([organic.terms[0]]);
    assert.ok(all.reportedGrades > latest.reportedGrades);
    assert.equal(await getGradeHistory("01:160:999"), null);
    assert.equal(await getGradeHistory("11:160:307"), null, "An absent listing in a supported school does not inherit SAS grades");
    await getGradeHistory("01:160:161");
    assert.equal(requests, 2, "Different courses in a cached subject need no additional request");
  } finally { globalThis.fetch = originalFetch; }
});
