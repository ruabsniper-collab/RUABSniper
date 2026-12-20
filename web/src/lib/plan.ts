import type { SectionWithCourse as Section } from "../types/db";
import { checkConflict, type ScheduleBlock } from "./schedule";
import { militaryToMinutes, DAY_LABELS } from "./time";
import { matchesProfessorFilters } from "./courseSearch";

export function timed(s: Section) {
  return s.meeting_times.length > 0 && s.meeting_times.every(m => {
    const start = militaryToMinutes(m.start), end = militaryToMinutes(m.end);
    const clock = /^(?:[01]?\d|2[0-3])[0-5]\d$/;
    return m.day && Object.hasOwn(DAY_LABELS, m.day) && clock.test(m.start ?? "") && clock.test(m.end ?? "") &&
      start != null && end != null && start < end;
  });
}

export function fits(s: Section, schedule: ScheduleBlock[], buffer: number, minRating = 0) {
  return timed(s) && (!minRating || matchesProfessorFilters(s, { minRating })) &&
    !checkConflict(s.meeting_times, schedule, undefined, buffer);
}

export function blocksFor(s: Section): ScheduleBlock[] {
  return s.meeting_times.map((m,i) => ({
    id: s.index_number + "-" + i, label: s.courses.title + " · " + s.section_number,
    courseKey: s.courses.subject_code + ":" + s.courses.course_number,
    day: m.day!, start: m.start!, end: m.end!, campus: m.campus ?? undefined
  }));
}

export type Goal = "days" | "rating" | "late";
type Plan = { sections: Section[]; blocks: ScheduleBlock[]; score: number };

// Bound work for large lab groups. Keep several partial weeks so a conflict
// with a later course needn't discard every alternative.
export function optimize(groups: Section[][], fixed: ScheduleBlock[], goal: Goal, buffer: number) {
  if (!groups.length || groups.length > 8) return {plans:[] as Plan[],limited:false};
  let plans: Plan[] = [{ sections: [], blocks: fixed, score: 0 }];
  let limited = false;
  const choices = groups.map(g => g.filter(s => fits(s, fixed, buffer))).sort((a,b) => a.length-b.length);
  const term = choices[0]?.[0];
  if (!term) return { plans: [], limited };
  for (const options of choices) {
    const next: Plan[] = [];
    for (const s of options) {
      if (s.term_year !== term.term_year || s.term_code !== term.term_code) continue;
      const meetings = blocksFor(s);
      for (const p of plans) {
        if (checkConflict(s.meeting_times,p.blocks,undefined,buffer)) continue;
        const blocks = p.blocks.concat(meetings);
        const sections = p.sections.concat(s);
        const days = new Set(blocks.map(b => b.day)).size;
        const earliest = Math.min(...blocks.map(b => militaryToMinutes(b.start) ?? 1440));
        const rating = sections.reduce((sum,row) => sum + (row.professorRating?.avg_rating ?? 0),0);
        const score = goal === "days" ? -days*100 + rating : goal === "late" ? earliest*100 + rating : rating*100 - days;
        next.push({ blocks, sections, score });
      }
    }
    next.sort((a,b) => b.score-a.score);
    if (next.length > 48 && options !== choices.at(-1)) limited = true;
    plans = next.slice(0,48);
    if (!plans.length) break;
  }
  return { plans: plans.slice(0,3), limited };
}
