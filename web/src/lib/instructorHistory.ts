import subjects from "../data/instructor-subjects.json";
import type { GradeTerm } from "./gradeHistory";

export type InstructorHistory = Record<string, GradeTerm[]>;
type Subject = Record<string, Record<string, Record<string, number[]>>>;

export async function loadInstructors(course: string, signal: AbortSignal): Promise<InstructorHistory> {
  const subject = /^01:(\d{3}):\d{3}$/.exec(course)?.[1];
  if (!subject || !subjects.includes(subject)) return {};
  const filename = subject === "640" ? "640-lectures" : subject;
  const response = await fetch("/data/instructors/2026-12-14/" + filename + ".json", {
    signal: typeof AbortSignal.any === "function" ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : signal,
  });
  if (!response.ok) throw new Error("Instructor grades unavailable");
  const data: Subject = await response.json();
  const result: InstructorHistory = {};
  for (const [name, terms] of Object.entries(data[course] ?? {})) {
    result[name] = Object.entries(terms).map(([term, counts]) => {
      const [year, code] = term.split("-").map(Number);
      if (!/^\d{4}-[0179]$/.test(term) || counts.length !== 7 ||
          !counts.every(n => Number.isSafeInteger(n) && n >= 0) || counts.reduce((a,b) => a+b,0) < 10)
        throw new Error("Invalid instructor grades");
      return { year, code, counts, sections: null, nonLetterGradesComplete: false as const };
    }).sort((a,b) => b.year - a.year || b.code - a.code);
  }
  return result;
}
