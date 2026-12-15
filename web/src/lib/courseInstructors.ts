import type { Section } from "../types/db";
import matches from "../data/course-matches.json";
import { sectionProfile } from "./sectionProfiles";

// Rutgers sometimes omits the given name. Only expand reviewed Spring 2027
// listings, and never transfer a surname-only rating to an unrelated course.
const reviewed = [
  // https://foodsci.rutgers.edu/faculty/Ponnusamy/
  ["ponnusamy", "chitra", "2129323", ["11:400:106", "11:400:107", "11:400:450", "11:400:493", "11:400:494", "11:015:112", "11:015:113"]],
  // https://chem.rutgers.edu/images/syllabi/Summer_2025/Summer_2025_Syllabus_Intro_to_Experimentation_GenChemLab_I_0_160_171.pdf
  ["vitarelli", "michael", "801059", ["01:160:171"]],
  // https://biology.rutgers.edu/images/2026%20uploads/119%20accessible/119%20116%20Gen%20Bio%20II%20spring%202026%20syllabus%20accessible.pdf
  ["stern cardinale", "daniel", "2616877", ["01:119:116"]],
  // https://libguides.rutgers.edu/chem-311-fall-2026
  ["govindarajoo", "geeta", "445220", ["01:160:311"]],
  // https://dbm.rutgers.edu/undergraduate/microbiology/courses/11-680-390
  ["rauschenbach", "ines", "1427420", ["11:680:390"]],
  // New Brunswick math faculty, checked against the department directory
  // and teaching schedules. Only use on the listed Spring 2027 math courses.
  // https://math.rutgers.edu/people/lecturers
  // https://iw3.math.rutgers.edu/schedule/undergraduate-2026-spring.html
  // https://iw3.math.rutgers.edu/schedule/undergraduate-2026-fall.html
  ["shtelen", "vladimir", "209196", ["01:640:152", "01:640:251"]],
  ["vasquez", "jennifer", "2817362", ["01:640:152"]],
  ["scheiman", "david", "859214", ["01:640:250", "01:640:251"]],
  ["guadagni", "joseph", "2256203", ["01:640:135", "01:640:251"]],
  ["sprague", "gabriela", "2737650", ["01:640:112", "01:640:251"]],
  ["benedict", "krista", "1679982", ["01:640:111"]],
  ["o'halloran", "roger", "2893554", ["01:640:026", "01:640:103"]],
  ["hiveley", "aurora", "3127316", ["01:640:244"]],
  ["alexander", "christopher", "3146697", ["01:640:421"]],
  ["bifulco", "christina", "2759955", ["01:640:106"]],
  ["abadir", "rasha", "2699414", ["01:640:112", "01:640:250"]],
  ["sequin", "matthew", "1862610", ["01:640:130"]],
  ["forgoston", "sacha", "2183261", ["01:640:104", "01:640:106"]],
  ["dunkelman", "jodi", "2876484", ["01:640:103"]],
  ["bahri", "mohamed", "3058081", ["01:640:250"]],
  ["matveev", "konstantin", "2512871", ["01:640:250", "01:640:478"]],
  ["kontorovich", "alex", "2055469", ["01:640:311", "01:640:492"]],
  ["hamlin", "joy", "2892746", ["01:640:244", "01:640:300", "01:640:350"]],
] as const;

const bySurname = new Map<string, { full: string; id: string; courses: readonly string[] }>();
const byName = new Map<string, string>();
type Match = readonly [string, string, string, readonly string[]];
for (const [surname, first, id, courses] of [...reviewed, ...matches as unknown as Match[]]) {
  const full = surname + ", " + first;
  const existing = bySurname.get(surname);
  if (existing && (existing.full !== full || existing.id !== id)) continue;
  bySurname.set(surname, { full, id, courses: [...new Set([...(existing?.courses ?? []), ...courses])] });
  byName.set(full, surname);
}

export function courseInstructors(section: Section, code: string | null | undefined) {
  if (section.term_year !== 2027 || section.term_code !== 1 || !code) return section.instructors;
  return section.instructors.map(name => {
    const profile = sectionProfile(section.term_year, section.term_code, code, name);
    if (profile) return profile.instructor_name.toUpperCase();
    const entry = bySurname.get(name.trim().toLowerCase());
    return entry?.courses.includes(code) ? entry.full.toUpperCase() : name;
  });
}

export function directoryKey(name: string) {
  return byName.get(name) ?? name;
}

export function reviewedName(key: string, id: string | null) {
  const entry = bySurname.get(key);
  return entry && entry.id === id ? entry.full : key;
}
