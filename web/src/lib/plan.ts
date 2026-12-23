import type { SectionWithCourse as Section } from "../types/db";
import { checkConflict, type ScheduleBlock } from "./schedule";
import { militaryToMinutes, DAY_LABELS } from "./time";
import { matchesProfessorFilters } from "./courseSearch";

export function asynchronous(m: Section["meeting_times"][number]) {
  return m.campus?.trim().toUpperCase() === "ONLINE" && !m.day && !m.start && !m.end;
}

function meetings(s: Section) {
  return s.meeting_times.filter(m => !asynchronous(m));
}

export function fullyAsync(s: Section) {
  return s.meeting_times.length > 0 && s.meeting_times.every(asynchronous);
}

export function schedulable(s: Section) {
  if (fullyAsync(s)) return true;
  const fixed = meetings(s);
  return fixed.length > 0 && fixed.every(m => {
    const start = militaryToMinutes(m.start), end = militaryToMinutes(m.end);
    const clock = /^(?:[01]?\d|2[0-3])[0-5]\d$/;
    return m.day && Object.hasOwn(DAY_LABELS, m.day) && clock.test(m.start ?? "") && clock.test(m.end ?? "") &&
      start != null && end != null && start < end;
  });
}

export function courseKey(s: Section) {
  return s.courses.subject_code + ":" + s.courses.course_number;
}

// Only an explicit replacement removes the saved meetings for that course.
export function retainedBlocks(fixed: ScheduleBlock[], replacements: Section[]) {
  const keys = new Set(replacements.map(courseKey));
  return fixed.filter(b => !b.courseKey || !keys.has(b.courseKey));
}

export function fits(s: Section, schedule: ScheduleBlock[], buffer: number, minRating = 0) {
  return schedulable(s) && (!minRating || matchesProfessorFilters(s, { minRating })) &&
    !checkConflict(s.meeting_times, schedule, undefined, buffer) &&
    meetings(s).every((m,i) => i === 0 || !checkConflict([m],blocksFor(s).slice(0,i),undefined,buffer));
}

export function blocksFor(s: Section): ScheduleBlock[] {
  if (fullyAsync(s)) return [{
    id:s.index_number+"-async", label:s.courses.title+" · "+s.section_number,
    courseKey:courseKey(s), asynchronous:true, campus:"ONLINE", day:"", start:"", end:""
  }];
  return meetings(s).map((m,i) => ({
    id: s.index_number + "-" + i, label: s.courses.title + " · " + s.section_number,
    courseKey: courseKey(s),
    day: m.day!, start: m.start!, end: m.end!, campus: m.campus ?? undefined
  }));
}

export type Goal = "days" | "rating" | "late";
type Plan = { sections: Section[]; blocks: ScheduleBlock[]; score: number };

const RMP_PRIOR_MEAN = 3.5;
const RMP_PRIOR_WEIGHT = 10;

export function verifiedRating(section: Section) {
  const r = section.professorRating;
  if (!r || r.confidence < 0.72 || r.match_method === "none" || r.avg_rating == null || (r.num_ratings ?? 0) <= 0) {
    return null;
  }
  return r as typeof r & { avg_rating: number; num_ratings: number };
}

/** Bayesian-weighted RMP score so a single 5.0 cannot outrank a 4.9 across 70 reviews. */
export function weightedRating(section: Section): number {
  const r = verifiedRating(section);
  if (!r) return 0;
  return (r.num_ratings * r.avg_rating + RMP_PRIOR_WEIGHT * RMP_PRIOR_MEAN) / (r.num_ratings + RMP_PRIOR_WEIGHT);
}

// Bound work for large lab groups. Keep several partial weeks so a conflict
// with a later course needn't discard every alternative.
export function optimize(groups: Section[][], fixed: ScheduleBlock[], goal: Goal, buffer: number) {
  if (!groups.length || groups.length > 8) return {plans:[] as Plan[],limited:false};
  let plans: Plan[] = [{ sections: [], blocks: fixed, score: 0 }];
  let limited = false;
  const choices = groups.map(g => g.filter(s => fits(s, fixed, buffer))).sort((a,b) => a.length-b.length);
  const term = choices[0]?.[0];
  if (!term) return { plans: [], limited };
  for (const [step, options] of choices.entries()) {
    const pending = choices.slice(step + 1);
    const next: Plan[] = [];
    for (const s of options) {
      if (s.term_year !== term.term_year || s.term_code !== term.term_code) continue;
      const meetings = blocksFor(s);
      for (const p of plans) {
        if (checkConflict(s.meeting_times,p.blocks,undefined,buffer)) continue;
        const blocks = p.blocks.concat(meetings);
        // Eliminate dead ends before trimming the frontier.
        if (pending.some(group => !group.some(other =>
          !checkConflict(other.meeting_times,blocks,undefined,buffer)))) continue;
        const sections = p.sections.concat(s);
        const scheduled = blocks.filter(b=>!b.asynchronous);
        const days = new Set(scheduled.map(b => b.day)).size;
        const earliest = Math.min(1440,...scheduled.map(b => militaryToMinutes(b.start) ?? 1440));
        const rating = sections.reduce((sum,row) => sum + weightedRating(row),0);
        const score = goal === "days" ? -days*100 + rating : goal === "late" ? earliest*100 + rating : rating*100 - days;
        next.push({ blocks, sections, score });
      }
    }
    next.sort((a,b) => b.score-a.score);
    // Parallel lab sections often have identical hours. Keep the highest
    // scoring representative of each timetable, rather than 48 clones.
    const seen = new Set<string>();
    plans = [];
    for (const plan of next) {
      const signature = JSON.stringify(plan.sections.map(row =>
        meetings(row).map(m=>[m.day,m.start,m.end,m.campus]).sort()));
      if (seen.has(signature)) continue;
      if (plans.length === 48) { if (pending.length) limited = true; break; }
      seen.add(signature);
      plans.push(plan);
    }
    if (!plans.length) break;
  }
  return { plans: plans.slice(0,3), limited };
}
