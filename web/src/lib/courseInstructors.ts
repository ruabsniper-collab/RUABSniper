import type { Section } from "../types/db";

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
  // https://iw3.math.rutgers.edu/schedule/courses/01-640-251-table.html
  ["shtelen", "vladimir", "209196", ["01:640:251"]],
] as const;

const bySurname = new Map<string, { full: string; id: string; courses: readonly string[] }>();
const byName = new Map<string, string>();
for (const [surname, first, id, courses] of reviewed) {
  const full = surname + ", " + first;
  bySurname.set(surname, { full, id, courses });
  byName.set(full, surname);
}

export function courseInstructors(section: Section, code: string | null | undefined) {
  if (section.term_year !== 2027 || section.term_code !== 1 || !code) return section.instructors;
  return section.instructors.map(name => {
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
