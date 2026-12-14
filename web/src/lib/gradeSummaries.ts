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
  if (!pending) pending = fetch(`${GRADE_SOURCE.dataPath}/summaries.json`, { signal: AbortSignal.timeout(15000) }).then(async response => {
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

export function filterAndSortByGpa(sections: SectionWithCourse[], summaries: GradeSummaries, minGpa?: number, sortByGpa = false, minGradeCount = 0): SectionWithCourse[] {
  if (minGpa == null && !minGradeCount && !sortByGpa) return sections;
  // Compute each exact listing's score once, including cross-listed sections.
  const scored = sections.map(section => {
    const [gpa, count] = sectionGpa(section, summaries) ?? [null, 0];
    return { section, score: count > 0 ? gpa ?? -1 : -1, count };
  });
  const matches = scored.filter(({ score, count }) =>
    (minGpa == null || score >= minGpa) && (!minGradeCount || (score >= 0 && count >= minGradeCount)));
  if (sortByGpa) matches.sort((a, b) => b.score - a.score);
  return matches.map(row => row.section);
}
