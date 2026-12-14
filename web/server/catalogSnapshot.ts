import type { Course, Section, ProfessorRmpMatch } from "../src/types/db.ts";

export const CATALOG_COLUMNS = "id,subject_code,subject_description,course_number,title,credits,core_codes,core_details:raw->coreCodes,course_string:raw->>courseString,section_listings:raw->section_listings,sections(id,index_number,section_number,instructors,meeting_times,comments)";
export const RATING_COLUMNS = "instructor_name,avg_rating,num_ratings,confidence,match_method,profile_url,difficulty,would_take_again_percent,rmp_first_name,rmp_last_name,rmp_legacy_id";
type CatalogCourse = Course & { sections: Section[]; core_details?: { coreCode?: string; coreCodeDescription?: string }[] };
type PackedCourse = [string, string, string | null, string, string | null, string, number | null, string[], Course["section_listings"], [string, string, string, string[], Section["meeting_times"], string | null][]];
type PackedRating = [string, number | null, number | null, number, ProfessorRmpMatch["match_method"], string | null, number | null, number | null, string | null, string | null, string | null];
export type CatalogSnapshot = { version: 2; year: number; code: number; builtAt: string; coreNames?: Record<string,string>; courses: PackedCourse[]; ratings: PackedRating[] };

export function packCatalog(year: number, code: number, courses: CatalogCourse[], ratings: ProfessorRmpMatch[]): CatalogSnapshot {
  const coreNames: Record<string, string> = {};
  for (const c of courses) for (const core of c.core_details ?? []) {
    if (core.coreCode && core.coreCodeDescription) coreNames[core.coreCode] = core.coreCodeDescription;
  }
  return { coreNames, version: 2, year, code, builtAt: new Date().toISOString(),
    courses: courses.map(c => [c.id, c.subject_code, c.subject_description, c.course_number, c.course_string ?? null, c.title, c.credits, c.core_codes, c.section_listings ?? null,
      c.sections.map(s => [s.id, s.index_number, s.section_number, s.instructors, s.meeting_times, s.comments])]),
    ratings: ratings.map(r => [r.instructor_name, r.avg_rating, r.num_ratings, r.confidence, r.match_method, r.profile_url, r.difficulty, r.would_take_again_percent, r.rmp_first_name ?? null, r.rmp_last_name ?? null, r.rmp_legacy_id ?? null]),
  };
}

export function unpackCatalog(data: CatalogSnapshot): { courses: CatalogCourse[]; ratings: ProfessorRmpMatch[] } {
  if (data.version !== 2 || !Array.isArray(data.courses) || !Array.isArray(data.ratings) || !Number.isFinite(Date.parse(data.builtAt))) throw new Error("Invalid catalog snapshot");
  const term = { term_year: data.year, term_code: data.code, updated_at: data.builtAt };
  return { courses: data.courses.map(c => ({ ...term, id: c[0], campus: "NB", subject_code: c[1], subject_description: c[2], course_number: c[3], course_string: c[4], title: c[5], credits: c[6], core_codes: c[7], core_details: c[7].map(coreCode => ({ coreCode, coreCodeDescription: data.coreNames?.[coreCode] })), section_listings: c[8],
    sections: c[9].map(s => ({ ...term, id: s[0], course_id: c[0], index_number: s[1], section_number: s[2], instructors: s[3], meeting_times: s[4], comments: s[5], open: null, availabilityCheckedAt: null })),
  })), ratings: data.ratings.map(r => ({ instructor_name: r[0], avg_rating: r[1], num_ratings: r[2], confidence: r[3], match_method: r[4], profile_url: r[5], difficulty: r[6], would_take_again_percent: r[7],
    rmp_legacy_id: r[10], rmp_first_name: r[8], rmp_last_name: r[9], rmp_department: null, updated_at: data.builtAt })),
  };
}
