import { GRADE_SOURCE, gradeCourseCode } from "./gradeHistory";
import type { Course, SectionWithCourse } from "../types/db";

export type GradeSummary = [gpa: number | null, letterGrades: number];
export type GradeSummaries = Record<string, GradeSummary>;
let cached: GradeSummaries | null = null;
let pending: Promise<GradeSummaries> | null = null;

export function cachedGradeSummary(course: Course): GradeSummary | null | undefined {
  const code = gradeCourseCode(course);
  return code ? cached ? cached[code] ?? null : undefined : null;
}

export function loadGradeSummaries(): Promise<GradeSummaries> {
  if (cached) return Promise.resolve(cached);
  if (!pending) pending = fetch(`${GRADE_SOURCE.dataPath}/summaries.json`).then(async response => {
    if (!response.ok) throw new Error("Couldn't load course GPAs. Please try again.");
    const data: unknown = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.entries(data).some(([code, value]) =>
      !/^\d{2}:\d{3}:\d{3}$/.test(code) || !Array.isArray(value) || value.length !== 2 ||
      !(value[0] === null || typeof value[0] === "number" && Number.isFinite(value[0]) && value[0] >= 0 && value[0] <= 4) ||
      !Number.isSafeInteger(value[1]) || value[1] < 0)) throw new Error("Invalid course GPA data");
    cached = data as GradeSummaries;
    return cached;
  }).finally(() => { pending = null; });
  return pending;
}

export function sectionGpa(section: SectionWithCourse, summaries: GradeSummaries): GradeSummary | null {
  const code = gradeCourseCode(section.courses);
  return code ? summaries[code] ?? null : null;
}

export function filterAndSortByGpa(sections: SectionWithCourse[], summaries: GradeSummaries, minGpa?: number, sortByGpa = false): SectionWithCourse[] {
  const matches = minGpa == null ? sections : sections.filter(section => {
    const summary = sectionGpa(section, summaries);
    return summary?.[0] != null && summary[1] > 0 && summary[0] >= minGpa;
  });
  if (!sortByGpa) return matches;
  const score = (section: SectionWithCourse) => {
    const summary = sectionGpa(section, summaries);
    return summary && summary[1] > 0 ? summary[0] ?? -1 : -1;
  };
  return [...matches].sort((a, b) => score(b) - score(a));
}
