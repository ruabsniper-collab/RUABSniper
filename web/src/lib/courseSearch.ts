import type { Course, ProfessorRmpMatch, SectionWithCourse } from "../types/db";

export type SearchScope = "all" | "subject" | "core";

const aliases: Record<string, string> = { calc: "calculus", chem: "chemistry", orgo: "organic", phys: "physics",
  psych: "psychology", acct: "accounting", mgmt: "management", engg: "engineering", sci: "science", lab: "laboratory",
  intro: "introduction", gen: "general", i: "1", ii: "2", iii: "3", iv: "4" };
const normalize = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/([a-z])(\d)/g,"$1 $2").replace(/(\d)([a-z])/g,"$1 $2").replace(/[^a-z0-9]+/g, " ").trim();
const words = (text: string) => normalize(text).split(/\s+/).filter(Boolean).map(word => aliases[word] ?? word);
const documents = new WeakMap<Course, { title: string[]; subject: string[] }>();
function phraseAtWord(text:string,query:string):boolean {
  let at=text.indexOf(query);
  while(at>=0){if(at===0 || !/[a-z0-9]/.test(text[at-1]))return true;at=text.indexOf(query,at+1);}
  return false;
}

/** One insertion, deletion, substitution or adjacent transposition. No matrix allocation. */
function oneTypo(a: string, b: string): boolean {
  if (a.length < 4 || b.length < 3 || Math.abs(a.length - b.length) > 1) return false;
  let i=0; while(i<a.length && i<b.length && a[i]===b[i]) i++;
  if(i===a.length || i===b.length) return true;
  if(a.length===b.length) return a.slice(i+1)===b.slice(i+1) ||
    a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2);
  return a.length>b.length ? a.slice(i+1)===b.slice(i) : a.slice(i)===b.slice(i+1);
}

export function canBroadenCourseSearch(query: string, scope: SearchScope): boolean {
  return scope !== "core" && !/^[\d\s:-]+$/.test(query) && words(query).some(word=>/^[a-z]{4,}$/.test(word));
}

/** Compile once per query; stable catalog objects reuse their normalized words. */
export function createCourseSearch(query: string, scope: SearchScope = "all", allowTypos=true): (course: Course) => boolean {
  const q=query.trim().toLowerCase(), tokens=words(query);
  const broaden=canBroadenCourseSearch(query,scope);
  const evaluate=(course:Course) => {
    if(!q) return true;
    const subject=/^\d{1,3}$/.test(q) ? course.subject_code===q.padStart(3,"0") : phraseAtWord(course.subject_description?.toLowerCase()??"",q);
    const core=course.core_codes.some(code=>code.toLowerCase()===q);
    if(scope==="core") return core;
    if(subject || scope==="all" && (core || phraseAtWord(course.title.toLowerCase(),q) || course.course_number===q ||
      course.course_string?.toLowerCase()===q)) return true;
    if(!broaden) return false;
    let doc=documents.get(course);
    if(!doc){doc={title:words(course.title),subject:words(course.subject_description??"")};documents.set(course,doc);}
    const candidates=scope==="subject" ? doc.subject : [...doc.title,...doc.subject,course.subject_code,course.course_number];
    let typos=0;
    return tokens.every(token=>{
      if(candidates.some(word=>word===token || word.startsWith(token))) return true;
      if(!allowTypos || ++typos>1 || !/^[a-z]{4,}$/.test(token)) return false;
      return candidates.some(word=>oneTypo(token,word) || word.length>token.length &&
        (oneTypo(token,word.slice(0,token.length)) || oneTypo(token,word.slice(0,token.length+1))));
    });
  };
  const matched=new WeakMap<Course,boolean>();
  return course=>{
    const previous=matched.get(course);
    if(previous!==undefined)return previous;
    const result=evaluate(course);matched.set(course,result);return result;
  };
}

const instructorWords = new Map<string, string[]>();
export function instructorSearch(query: string) {
  const tokens = normalize(query).split(" ").filter(Boolean);
  if (!tokens.length || !tokens.some(word => word.length >= 2) || /\d/.test(query)) return () => false;
  return (name: string) => {
    let parts = instructorWords.get(name);
    if (!parts) {
      if (instructorWords.size >= 12000) instructorWords.clear();
      parts = normalize(name).split(" ");
      instructorWords.set(name, parts);
    }
    return tokens.every(token => parts.some(part => part.startsWith(token)));
  };
}

/** Prefer real word/prefix matches; broaden spelling only when those are empty. */
export function filterCourseSearch<T extends {courses:Course; instructors?: string[]}>(rows:T[],query:string,scope:SearchScope="all"):T[]{
  const strict=createCourseSearch(query,scope,false);
  const professor = instructorSearch(query);
  const exact=rows.filter(row=>strict(row.courses) || (scope === "all" && row.instructors?.some(professor)));
  if(exact.length || !canBroadenCourseSearch(query,scope))return exact;
  const tolerant=createCourseSearch(query,scope);
  return rows.filter(row=>tolerant(row.courses));
}

export function sortSectionsByRating(sections: SectionWithCourse[]): SectionWithCourse[] {
  const score = (section: SectionWithCourse) => {
    const rating = section.professorRating;
    return rating && rating.confidence >= 0.72 && rating.match_method !== "none" && (rating.num_ratings ?? 0) > 0 ? rating.avg_rating ?? -1 : -1;
  };
  return [...sections].sort((a, b) => score(b) - score(a)
    || (score(a) >= 0 ? (b.professorRating?.num_ratings ?? 0) - (a.professorRating?.num_ratings ?? 0) : 0));
}

export function matchesCatalogFilters(course: Course, filters: { subjectCode?: string; coreCodes?: string[] }): boolean {
  if (filters.subjectCode && course.subject_code !== filters.subjectCode) return false;
  return !filters.coreCodes?.length || filters.coreCodes.some(code => course.core_codes.some(actual => actual.toLowerCase() === code.toLowerCase()));
}

// Quote PostgREST values so punctuation in a course/subject name cannot
// change the structure of the OR filter. Treat wildcard characters literally.
export function courseSearchFilter(query: string, scope: SearchScope): string {
  const q = query.trim();
  const pattern = JSON.stringify(`%${q.replace(/[\\%_]/g, "\\$&")}%`);
  const subject = /^\d{1,3}$/.test(q)
    ? `subject_code.eq.${q.padStart(3, "0")}`
    : `subject_description.ilike.${pattern}`;
  // JSON text searches are case-insensitive and include alternate listings.
  // Exact section-level code matching below removes substring matches.
  const core = `raw->>coreCodes.ilike.${pattern},raw->>section_listings.ilike.${pattern}`;
  if (scope === "subject") return subject;
  if (scope === "core") return core;
  if (/^\d{1,3}$/.test(q)) return `${subject},course_number.eq.${q}`;
  return `title.ilike.${pattern},subject_description.ilike.${pattern},raw->>listing_titles.ilike.${pattern},${core}`;
}

export function matchesCourseSearch(course: Course, query: string, scope: SearchScope): boolean {
  return createCourseSearch(query,scope)(course);
}

export function matchesProfessorFilters(section: SectionWithCourse, filters: {
  minRating?: number;
  minRatingCount?: number;
  requireRmpMatch?: boolean;
  includeUnratedWhenFiltering?: boolean;
}): boolean {
  const ratings = section.professorRatings ?? [section.professorRating ?? null];
  const confident = (rating: ProfessorRmpMatch | null | undefined): rating is ProfessorRmpMatch =>
    Boolean(rating && rating.match_method !== "none" && rating.confidence >= 0.72);
  // A minimum count excludes unknown/low-count co-instructors too. A highly
  // rated instructor must not hide an unrated co-instructor on the same section.
  if ((filters.minRatingCount ?? 0) > 0 && (section.instructors.length === 0 ||
      ratings.length !== section.instructors.length ||
      ratings.some(rating => !confident(rating) || (rating.num_ratings ?? 0) < filters.minRatingCount!))) return false;
  const matched = ratings.filter(confident);
  if (filters.requireRmpMatch && matched.length === 0) return false;
  if (filters.minRating != null) {
    if (matched.length === 0) return Boolean(filters.includeUnratedWhenFiltering);
    return matched.some(rating => (rating.avg_rating ?? 0) >= filters.minRating!);
  }
  return true;
}
