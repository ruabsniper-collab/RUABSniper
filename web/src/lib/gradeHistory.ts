import manifest from "../data/grade-history-manifest.json";
import semesterRows from "../data/semester-breakdowns.json";
import type { Course } from "../types/db";
import type { Term } from "./term";
import { termKey, termLabel } from "./term";

export const GRADE_SOURCE = manifest;
export type GradeTerm = Term & { counts: number[]; sections: number | null; sourceId?: string; unclassifiedOtherGrades?: number;
  period?: { from: Term; to: Term }; nonLetterGradesComplete?: false };
export type GradeHistory = { courseCode: string; terms: GradeTerm[] };
export function gradeRecordLabel(record: GradeTerm): string {
  return record.period ? `${record.period.from.year}–${record.period.to.year} combined` : termLabel(record);
}
export function gradeRecordKey(record: GradeTerm): string {
  return record.period ? `period:${termKey(record.period.from)}:${termKey(record.period.to)}` : termKey(record);
}
const cache = new Map<string, Record<string, GradeTerm[]>>();
const pending = new Map<string, Promise<Record<string, GradeTerm[]>>>();

async function loadSubject(subject: string) {
  const response = await fetch(`${manifest.dataPath}/${subject}.json`, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("Couldn't load grade history");
  const data = await response.json() as Record<string, GradeTerm[]>;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid grade history");
  if (cache.size >= 12) cache.delete(cache.keys().next().value!);
  cache.set(subject, data);
  return data;
}

const POINTS: Record<string, number> = { A: 4, "B+": 3.5, B: 3, "C+": 2.5, C: 2, D: 1, F: 0, XF: 0 };
const DISPLAY_GRADES = ["A", "B+", "B", "C+", "C", "D", "F"];
const COMBINED_HISTORY_SOURCES = ["mcgEngineering2026", "mcgFinance2026", "mcgAllSchools2026"];

// Course averages cluster much higher than individual passing grades.
// Share these bands between course cards and the selected history summary.
export function gpaTone(gpa: number): "high" | "mid" | "low" {
  return gpa >= 3.5 ? "high" : gpa >= 3 ? "mid" : "low";
}

export function gradeCourseCode(course: Pick<Course, "course_string" | "subject_code" | "course_number">): string | null {
  const code = course.course_string;
  const parts = code?.match(/^(\d{2}):(\d{3}):(\d{3})$/);
  return parts && parts[2] === course.subject_code && parts[3] === course.course_number ? code! : null;
}

export async function getGradeHistory(courseCode: string, signal?: AbortSignal): Promise<GradeHistory | null> {
  const parts = courseCode.match(/^(\d{2}):(\d{3}):(\d{3})$/);
  if (!parts || !manifest.units.includes(parts[1]) || !manifest.subjects.includes(parts[2])) return null;
  const subject = parts[2];
  signal?.throwIfAborted();
  let data = cache.get(subject);
  if (!data) {
    // Cross-listed courses and rapid navigation can request the same file.
    // Cancelling one view must not break the others.
    let request = pending.get(subject);
    if (!request) {
      request = loadSubject(subject).finally(() => pending.delete(subject));
      pending.set(subject, request);
    }
    data = await request;
    signal?.throwIfAborted();
  }
  const terms = data[courseCode];
  if (terms === undefined) return null;
  if (!Array.isArray(terms) || !terms.every(term => Number.isInteger(term.year) && [0, 1, 7, 9].includes(term.code) &&
      (term.sourceId == null || manifest.sources.some(source => source.id === term.sourceId)) &&
      (term.sections === null ? ["nb2026", "mcg2026", ...COMBINED_HISTORY_SOURCES].includes(term.sourceId ?? "") : Number.isSafeInteger(term.sections) && term.sections > 0) &&
      (term.unclassifiedOtherGrades == null || term.sourceId === "mcg2026" && Number.isSafeInteger(term.unclassifiedOtherGrades) && term.unclassifiedOtherGrades >= 0) &&
      (term.period == null ? !COMBINED_HISTORY_SOURCES.includes(term.sourceId ?? "") && term.nonLetterGradesComplete == null :
        COMBINED_HISTORY_SOURCES.includes(term.sourceId ?? "") && term.sections === null && term.nonLetterGradesComplete === false &&
        term.period.from?.year === 2021 && term.period.from?.code === 1 && term.period.to?.year === 2025 && term.period.to?.code === 9 &&
        term.year === term.period.to.year && term.code === term.period.to.code) &&
      Array.isArray(term.counts) && term.counts.length === manifest.grades.length && term.counts.every(count => Number.isSafeInteger(count) && count >= 0))) {
    cache.delete(subject);
    throw new Error("Invalid grade history");
  }
  const rows = (semesterRows as Record<string, number[][]>)[courseCode];
  return { courseCode, terms: rows ? expandGradePeriod(terms, rows) : terms };
}

// My Class Grades displays semester charts separately from the catalog total.
// Replace a period only when every grade bucket reconciles, including zeros.
export function expandGradePeriod(terms: GradeTerm[], rows: number[][]): GradeTerm[] {
  const periods = terms.filter(t => t.period);
  if (periods.length !== 1 || !rows.length) return terms;
  const aggregate = periods[0];
  const { from, to } = aggregate.period!;
  const stamp = (t: Term) => t.year * 10 + t.code;
  const result = terms.filter(t => !t.period);
  const seen = new Set(result.map(stamp));
  const remaining = [...aggregate.counts];
  for (const row of rows) {
    const [year, code] = row;
    const letters = row.slice(2, 9);
    const reportedOutcomes = row[9];
    const letterTotal = letters.reduce((sum, count) => sum + count, 0);
    const id = stamp({ year, code });
    if (!Number.isInteger(year) || ![0,1,7,9].includes(code) || seen.has(id) ||
        id < stamp(from) || id > stamp(to) || (row.length !== 9 && row.length !== 10) ||
        !letters.every(n => Number.isSafeInteger(n) && n >= 0) ||
        (row.length === 10 && (!Number.isSafeInteger(reportedOutcomes) || reportedOutcomes < letterTotal))) return terms;
    seen.add(id);
    const counts = manifest.grades.map((_, i) => letters[i] ?? 0);
    counts.forEach((n, i) => remaining[i] -= n);
    result.push({ year, code, counts, sections: null, sourceId: aggregate.sourceId,
      ...(reportedOutcomes === undefined ? { nonLetterGradesComplete: false } :
        { unclassifiedOtherGrades: reportedOutcomes - letterTotal }) });
  }
  return remaining.every(n => n === 0) ? result.sort((a,b) => stamp(b) - stamp(a)) : terms;
}

export function gradeSourcesFor(terms: GradeTerm[]) {
  const ids = new Set(terms.map(term => term.sourceId ?? "sas"));
  return manifest.sources.filter(source => ids.has(source.id));
}

export function summarizeGrades(terms: GradeTerm[]) {
  const counts: Record<string, number> = Object.fromEntries(manifest.grades.map(grade => [grade, 0]));
  for (const term of terms) term.counts.forEach((count, i) => { counts[manifest.grades[i]] += count; });
  const letterGrades = Object.keys(POINTS).reduce((sum, grade) => sum + counts[grade], 0);
  const points = Object.entries(POINTS).reduce((sum, [grade, value]) => sum + counts[grade] * value, 0);
  const unclassifiedOtherGrades = terms.reduce((sum, term) => sum + (term.unclassifiedOtherGrades ?? 0), 0);
  const complete = terms.every(term => term.nonLetterGradesComplete !== false);
  const reportedGrades = complete ? Object.values(counts).reduce((sum, count) => sum + count, unclassifiedOtherGrades) : null;
  return {
    letterGrades, reportedGrades, otherGrades: reportedGrades === null ? null : reportedGrades - letterGrades,
    withdrawals: !complete || unclassifiedOtherGrades > 0 ? null : counts.W,
    gpa: letterGrades ? points / letterGrades : null,
    aRate: letterGrades ? counts.A / letterGrades : null,
    distribution: DISPLAY_GRADES.map(grade => ({ grade, count: counts[grade] + (grade === "F" ? counts.XF : 0),
      percent: letterGrades ? (counts[grade] + (grade === "F" ? counts.XF : 0)) / letterGrades : 0 })),
  };
}
