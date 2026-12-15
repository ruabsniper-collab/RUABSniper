import subjects from "../data/instructor-subjects.json";
import type { GradeTerm } from "./gradeHistory";

export type InstructorHistory = Record<string, GradeTerm[]>;
type Subject = Record<string, Record<string, Record<string, number[]>>>;

// Each immutable file covers the entire subject. Reuse it across courses,
// keeping the underlying request independent of an individual page's signal.
const subjectsByCode = new Map<string, Promise<Subject>>();
async function fetchSubject(subject: string): Promise<Subject> {
  const response = await fetch("/data/instructors/2026-12-14-listings/" + subject + ".json", {
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error("Instructor grades unavailable");
  const data = await response.json();
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid instructor grades");
  return data;
}

export async function loadInstructors(course: string, signal: AbortSignal): Promise<InstructorHistory> {
  const subject = /^01:(\d{3}):\d{3}$/.exec(course)?.[1];
  if (!subject || !subjects.includes(subject)) return {};
  signal.throwIfAborted();
  let request = subjectsByCode.get(subject);
  if (!request) {
    if (subjectsByCode.size >= 8) subjectsByCode.delete(subjectsByCode.keys().next().value!);
    request = fetchSubject(subject);
    subjectsByCode.set(subject, request);
  }
  let data: Subject;
  try {
    data = await request;
  } catch (error) {
    if (subjectsByCode.get(subject) === request) subjectsByCode.delete(subject);
    throw error;
  }
  signal.throwIfAborted();
  const result: InstructorHistory = {};
  for (const [name, terms] of Object.entries(data[course] ?? {})) {
    result[name] = Object.entries(terms).map(([term, counts]) => {
      const [year, code] = term.split("-").map(Number);
      if (!/^\d{4}-[0179]$/.test(term) || !Array.isArray(counts) || counts.length !== 7 ||
          !counts.every(n => Number.isSafeInteger(n) && n >= 0) || counts.reduce((a,b) => a+b,0) < 10) {
        if (subjectsByCode.get(subject) === request) subjectsByCode.delete(subject);
        throw new Error("Invalid instructor grades");
      }
      return { year, code, counts, sections: null, nonLetterGradesComplete: false as const };
    }).sort((a,b) => b.year - a.year || b.code - a.code);
  }
  return result;
}
