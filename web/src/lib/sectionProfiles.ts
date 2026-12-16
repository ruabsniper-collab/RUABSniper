import rows from "../data/section-profiles.json";
import faculty from "../data/spring-faculty.json";
import type { ProfessorRmpMatch } from "../types/db";
import { trustedRating } from "./professorIdentity";

// Spring 2027 only. Evidence is a Rutgers archive, faculty listing, or RMP course code.
// Never key these profiles by surname alone across the entire catalog.
type Row = [string,string,string,string,string,number,number,number|null,number|null,string|null,string];
type Faculty = [string,string,string,string,number,number,number|null,number|null,string,Record<string,string>];
function* listings(): Generator<Row> {
  yield* rows as Row[];
  for (const [key,first,last,id,avg,count,difficulty,again,department,courses] of faculty as unknown as Faculty[]) {
    for (const [course, evidence] of Object.entries(courses)) {
      yield [course,key,first,last,id,avg,count,difficulty,again,department,evidence];
    }
  }
}
const profiles = new Map<string,ProfessorRmpMatch>();
export const refreshProfiles = new Map<string,string>();
for (const [course, catalogKey, first, last, id, avg, count, difficulty, again, department] of listings()) {
  // A full catalog key restricts the match to that spelling or the
  // reviewed full name. Never drop the given name to make a match.
  const name = catalogKey.split(",")[0] + ", " + first.toLowerCase();
  const rating: ProfessorRmpMatch = {
    instructor_name: name, rmp_legacy_id: id, rmp_first_name: first, rmp_last_name: last,
    rmp_department: department, avg_rating: avg, num_ratings: count, difficulty,
    would_take_again_percent: again, profile_url: "https://www.ratemyprofessors.com/professor/" + id,
    confidence: 1, match_method: "exact", updated_at: "2026-12-14T00:00:00Z"
  };
  if (!trustedRating(rating) || !count) continue;
  profiles.set(course + "|" + catalogKey, rating);
  profiles.set(course + "|" + name, rating);
  refreshProfiles.set(name, id);
}

export function sectionProfile(year: number, term: number, code: string | null | undefined, name: string) {
  if (year !== 2027 || term !== 1 || !code) return;
  const key = name.trim().toLowerCase();
  // Rutgers abbreviates Glodowski Trotta in the schedule. RMP lists D. Glodowski.
  return profiles.get(code + "|" + (key === "glodowski trott" ? "glodowski" : key));
}

export function sectionRating(year: number, term: number, code: string | null | undefined, name: string, live?: ProfessorRmpMatch) {
  const saved = sectionProfile(year, term, code, name);
  if (saved && live?.rmp_legacy_id !== saved.rmp_legacy_id) return saved;
  return live ?? null;
}
