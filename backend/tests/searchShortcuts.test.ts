import assert from "node:assert/strict";
import test from "node:test";
import { courseSearchFilter, filterCourseSearch } from "../../web/src/lib/courseSearch.js";
import type { Course } from "../../web/src/types/db.js";

const math = {
  title: "CALC II", subject_description: "Mathematics", subject_code: "640",
  course_number: "152", course_string: "01:640:152", core_codes: ["QQ"],
} as Course;
const chemistry = {
  title: "GENERAL CHEMISTRY", subject_description: "Chemistry", subject_code: "160",
  course_number: "162", course_string: "01:160:162", core_codes: [],
} as Course;

test("course shorthand matches exact numbers on the device and in the fallback query", () => {
  const courses = [{ courses: math }, { courses: chemistry }, { courses: { ...math, course_string: "14:640:152" } }];
  for (const q of ["MATH152", "Math 152", "640:152", "640 152", "640-152"]) {
    assert.deepEqual(filterCourseSearch(courses, q), [courses[0], courses[2]]);
    assert.equal(courseSearchFilter(q, "all"), "and(subject_code.eq.640,course_number.eq.152)");
  }
  for (const q of ["01:640:152", "01-640-152", "01 640 152"]) {
    assert.deepEqual(filterCourseSearch(courses, q), [courses[0]]);
  }
  assert.deepEqual(filterCourseSearch(courses, "chem 162"), [courses[1]]);
  assert.deepEqual(filterCourseSearch(courses, "math 153"), []);
  assert.deepEqual(filterCourseSearch(courses, "640:152", "subject"), []);
  assert.deepEqual(filterCourseSearch(courses, "chem162", "core"), []);
  assert.deepEqual(filterCourseSearch(courses, "160162"), []);
});

test("professor typo recovery is a last resort and never changes which profile is displayed", () => {
  const bryan = { courses: chemistry, instructors: ["LANGOWSKI, BRYAN"] };
  const brian = { courses: chemistry, instructors: ["LANGOWSKI, BRIAN"] };
  assert.deepEqual(filterCourseSearch([bryan], "Brian Langowski"), [bryan]);
  assert.deepEqual(filterCourseSearch([bryan], "Langowksi"), [bryan]);
  assert.deepEqual(filterCourseSearch([bryan], "Brian Langowksi"), []);
  assert.deepEqual(filterCourseSearch([bryan, brian], "Brian Langowski"), [brian]);
  assert.deepEqual(filterCourseSearch([bryan], "Langowksi", "subject"), []);
  assert.deepEqual(bryan.instructors, ["LANGOWSKI, BRYAN"]);
});

test("a fresh catalog gets fresh search matches even when the course ID is unchanged", () => {
  const initial = { courses: math };
  const fresh = { courses: { ...math, title: "ALGEBRA" } };
  assert.deepEqual(filterCourseSearch([initial], "calculus"), [initial]);
  assert.deepEqual(filterCourseSearch([fresh], "calculus"), []);
  assert.deepEqual(filterCourseSearch([fresh], "constructor"), []);
});
