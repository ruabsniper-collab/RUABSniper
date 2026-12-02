import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { GRADE_SOURCE, getGradeHistory, gradeCourseCode, summarizeGrades, type GradeTerm } from "../../web/src/lib/gradeHistory.js";
import { mergeCourseListings } from "../lib/courseListings.js";
import { filterAndSortByGpa, loadGradeSummaries, type GradeSummaries } from "../../web/src/lib/gradeSummaries.js";
import type { SectionWithCourse } from "../../web/src/types/db.js";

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
  const directory = new URL("../../web/public/data/grades/2026-08-03/", import.meta.url);
  assert.equal(readdirSync(directory).filter(file => file !== "summaries.json").length, 86);
  const summaries = JSON.parse(readFileSync(new URL("summaries.json", directory), "utf8")) as GradeSummaries;
  const totals = GRADE_SOURCE.grades.map(() => 0);
  let courses = 0, sourceRows = 0;
  for (const subject of GRADE_SOURCE.subjects) {
    const histories = JSON.parse(readFileSync(new URL(`${subject}.json`, directory), "utf8")) as Record<string, GradeTerm[]>;
    for (const [code, terms] of Object.entries(histories)) {
      const stats = summarizeGrades(terms);
      assert.equal(summaries[code][1], stats.letterGrades);
      if (stats.gpa === null) assert.equal(summaries[code][0], null);
      else assert.ok(Math.abs(summaries[code][0]! - stats.gpa) < 1e-12, `Summary GPA reconciles for ${code}`);
      courses++;
      assert.match(code, new RegExp(`^01:${subject}:\\d{3}$`));
      assert.equal(new Set(terms.map(term => `${term.year}-${term.code}`)).size, terms.length);
      for (const term of terms) {
        sourceRows += term.sections;
        assert.equal(term.counts.length, totals.length);
        assert.ok(term.counts.every(count => Number.isSafeInteger(count) && count >= 0));
        term.counts.forEach((count, i) => { totals[i] += count; });
      }
    }
  }
  assert.equal(courses, 3148);
  assert.equal(sourceRows, 43532);
  assert.deepEqual(totals, [493078,155266,152637,87421,79348,37932,63884,75,11124,20,46734,270,2,7,58,38223,47,259]);
  assert.deepEqual(totals, GRADE_SOURCE.gradeTotals);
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

test("all card badges share one summary request and a failed request remains retryable", async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async input => {
    requests++;
    assert.equal(String(input), "/data/grades/2026-08-03/summaries.json");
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
  const history = JSON.parse(readFileSync(new URL("../../web/public/data/grades/2026-08-03/160.json", import.meta.url), "utf8"));
  globalThis.fetch = async input => {
    requests++;
    assert.equal(String(input), "/data/grades/2026-08-03/160.json");
    return requests === 1 ? new Response("offline", { status: 503 }) : new Response(JSON.stringify(history));
  };
  try {
    assert.equal(await getGradeHistory("11:160:307"), null);
    assert.equal(await getGradeHistory("01:999:999"), null);
    assert.equal(await getGradeHistory("../other"), null);
    assert.equal(requests, 0);
    await assert.rejects(getGradeHistory("01:160:307"), /Couldn't load/);
    const organic = await getGradeHistory("01:160:307");
    assert.ok(organic?.terms.length);
    assert.equal(organic.courseCode, "01:160:307");
    const all = summarizeGrades(organic.terms);
    assert.equal(all.letterGrades, 8235, "Reconciles to a separate calculation from the source workbook");
    assert.ok(Math.abs(all.gpa! - 2.4341226472374013) < 1e-12);
    const latest = summarizeGrades([organic.terms[0]]);
    assert.ok(all.reportedGrades > latest.reportedGrades);
    assert.equal(await getGradeHistory("01:160:999"), null);
    await getGradeHistory("01:160:161");
    assert.equal(requests, 2, "Different courses in a cached subject need no additional request");
  } finally { globalThis.fetch = originalFetch; }
});
