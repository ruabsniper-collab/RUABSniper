import type { Course, ProfessorRmpMatch, SectionWithCourse } from "../types/db";

export type SearchScope = "all" | "subject" | "core";

export function byCatalogOrder(a: SectionWithCourse, b: SectionWithCourse) {
  return a.courses.subject_code.localeCompare(b.courses.subject_code)
    || a.courses.course_number.localeCompare(b.courses.course_number)
    || a.section_number.localeCompare(b.section_number) || a.id.localeCompare(b.id);
}

export function exactCourses(rows: SectionWithCourse[], query: string) {
  const title = query.trim().toLowerCase();
  if (!title || rows.length < 2) return [];
  const matches = new Map<string, SectionWithCourse>();
  for (const row of rows) {
    if (row.courses.title.toLowerCase() !== title) continue;
    matches.set(row.course_id, row);
    if (matches.size > 3) return [];
  }
  return [...matches.values()].sort((a,b) => (a.courses.course_string ?? a.courses.subject_code).localeCompare(b.courses.course_string ?? b.courses.subject_code));
}

const aliases = new Map(Object.entries({ calc: "calculus", chem: "chemistry", orgo: "organic", phys: "physics",
  psych: "psychology", acct: "accounting", mgmt: "management", engg: "engineering", sci: "science", lab: "laboratory", bio: "biology",
  intro: "introduction", gen: "general", i: "1", ii: "2", iii: "3", iv: "4" }));
const normalize = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/([a-z])(\d)/g,"$1 $2").replace(/(\d)([a-z])/g,"$1 $2").replace(/[^a-z0-9]+/g, " ").trim();
const words = (text: string) => normalize(text).split(/\s+/).filter(Boolean).map(word => aliases.get(word) ?? word);
// A bare code like "CS" can be a core. Only interpret abbreviations followed
// by a course number, and never fuzzy-match a different course or school.
const subjectAliases = new Map(Object.entries({
  cs: "198", chem: "160", math: "640", econ: "220", physics: "750", phys: "750",
  ece: "332", mae: "650", bio: "119", psych: "830", stat: "960", stats: "960",
  iti: "547", fin: "390", bme: "125", bait: "136", hrm: "533"
}));
// Rutgers chemistry titles omit "I"/"II", so map student sequence nicknames to
// the exact verified course numbers (primary lecture first, honors/engineering second).
type SequenceTarget = { subject: string; number: string; tier: number };
const ORGO_1: SequenceTarget[] = [{ subject: "160", number: "307", tier: 0 }, { subject: "160", number: "315", tier: 1 }];
const ORGO_2: SequenceTarget[] = [{ subject: "160", number: "308", tier: 0 }, { subject: "160", number: "316", tier: 1 }];
const GEN_CHEM_1: SequenceTarget[] = [
  { subject: "160", number: "161", tier: 0 },
  { subject: "160", number: "159", tier: 1 },
  { subject: "160", number: "163", tier: 1 },
];
const GEN_CHEM_2: SequenceTarget[] = [
  { subject: "160", number: "162", tier: 0 },
  { subject: "160", number: "160", tier: 1 },
  { subject: "160", number: "164", tier: 1 },
];
const sequenceAliases = new Map<string, SequenceTarget[]>([
  ["organic 1", ORGO_1],
  ["organic chemistry 1", ORGO_1],
  ["organic 2", ORGO_2],
  ["organic chemistry 2", ORGO_2],
  ["general chemistry 1", GEN_CHEM_1],
  ["chemistry 1", GEN_CHEM_1],
  ["general chemistry 2", GEN_CHEM_2],
  ["chemistry 2", GEN_CHEM_2],
]);
function sequenceTargets(query: string): SequenceTarget[] | undefined {
  const key = words(query).join(" ");
  return sequenceAliases.get(key);
}
function courseNumberParts(query: string) {
  const numeric = query.match(/^(?:(\d{2})[\s:-]+)?(\d{3})[\s:-]+(\d{3})$/);
  if (numeric) {
    const [, unit, subject, number] = numeric;
    return { unit, subject, number };
  }
  const shorthand = query.match(/^([a-z]+)[\s:-]*(\d{3})$/);
  const code = shorthand && subjectAliases.get(shorthand[1]);
  if (shorthand && code) return { unit: undefined, subject: code, number: shorthand[2] };
}
const documents = new WeakMap<Course, { all: string[]; subject: string[] }>();
const subjectDocuments = new Map<string, string[]>();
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

// Course objects are immutable within a catalog snapshot. Keep a small set of
// compiled matchers so a backspace or seat refresh can reuse its comparisons.
const recent = new Map<string, (course: Course) => boolean>();
export function createCourseSearch(query: string, scope: SearchScope = "all", allowTypos=true): (course: Course) => boolean {
  const q=query.trim().toLowerCase(), tokens=words(query);
  const key = `${scope}|${allowTypos}|${q}`;
  const cached = recent.get(key);
  if (cached) return cached;
  if (scope === "all") {
    const parts = courseNumberParts(q);
    if (parts) {
      const { unit, subject, number } = parts;
      return course => unit ? course.course_string === `${unit}:${subject}:${number}`
        : course.subject_code === subject && course.course_number === number;
    }
    const seq = sequenceTargets(query);
    if (seq) {
      const match = (course: Course) => seq.some(t => course.subject_code === t.subject && course.course_number === t.number);
      if (recent.size >= 10) recent.delete(recent.keys().next().value!);
      recent.set(key, match);
      return match;
    }
  }
  const broaden=canBroadenCourseSearch(query,scope);
  const numericSubject = /^\d{1,3}$/.test(q) ? q.padStart(3, "0") : null;
  const evaluate=(course:Course) => {
    if(!q) return true;
    const subject=numericSubject ? course.subject_code===numericSubject : phraseAtWord(course.subject_description?.toLowerCase()??"",q);
    const core=course.core_codes.some(code=>code.toLowerCase()===q);
    if(scope==="core") return core;
    if(subject || scope==="all" && (core || phraseAtWord(course.title.toLowerCase(),q) || course.course_number===q ||
      course.course_string?.toLowerCase()===q)) return true;
    if(!broaden) return false;
    let doc=documents.get(course);
    if(!doc){
      const description = course.subject_description ?? "";
      let subjectWords = subjectDocuments.get(description);
      if (!subjectWords) {
        subjectWords = words(description);
        if (subjectDocuments.size >= 512) subjectDocuments.clear();
        subjectDocuments.set(description, subjectWords);
      }
      doc={all: [...words(course.title),...subjectWords,course.subject_code,course.course_number],subject:subjectWords};
      documents.set(course,doc);
    }
    const candidates=scope==="subject" ? doc.subject : doc.all;
    let typos=0;
    return tokens.every(token=>{
      if(candidates.some(word=>word===token || word.startsWith(token))) return true;
      if(!allowTypos || ++typos>1 || !/^[a-z]{4,}$/.test(token)) return false;
      return candidates.some(word=>oneTypo(token,word) || word.length>token.length &&
        (oneTypo(token,word.slice(0,token.length)) || oneTypo(token,word.slice(0,token.length+1))));
    });
  };
  const matched=new WeakMap<Course,boolean>();
  const matcher = (course: Course) => {
    const previous=matched.get(course);
    if(previous!==undefined)return previous;
    const result=evaluate(course);matched.set(course,result);return result;
  };
  if (recent.size >= 10) recent.delete(recent.keys().next().value!);
  recent.set(key, matcher);
  return matcher;
}

const instructorWords = new Map<string, string[]>();
export function instructorSearch(query: string, allowTypo = false) {
  const tokens = normalize(query).split(" ").filter(Boolean);
  if (!tokens.length || !tokens.some(word => word.length >= 2) || /\d/.test(query)) return () => false;
  return (name: string) => {
    let parts = instructorWords.get(name);
    if (!parts) {
      if (instructorWords.size >= 12000) instructorWords.clear();
      parts = normalize(name).split(" ");
      instructorWords.set(name, parts);
    }
    let mistakes = 0;
    for (const token of tokens) {
      if (parts.some(part => part.startsWith(token))) continue;
      if (!allowTypo || token.length < 5 || ++mistakes > 1 || !parts.some(part => oneTypo(token, part))) return false;
    }
    return true;
  };
}

type SearchRow = { courses: Course; instructors?: string[] };
const localPrefixes = new WeakMap<SearchRow[], Map<string,SearchRow[]>>();

// Build in small idle slices. Publish only complete indexes, preserving catalog
// order. Keep the original rows for numeric, unusual and fuzzy queries.
export function indexLocalCourses(rows: SearchRow[], current: () => boolean) {
  const buckets = new Map<string,SearchRow[]>();
  const prefixes = new WeakMap<Course,Set<string>>();
  let at = 0;
  function slice() {
    if (!current()) return;
    const until = performance.now()+4;
    while (at < rows.length && performance.now() < until) {
      const row = rows[at++], c = row.courses;
      let keys = prefixes.get(c);
      if (!keys) {
        const text = [c.title,c.subject_description,...c.core_codes,c.course_string].join(" ");
        keys = new Set([...text.toLowerCase().split(/[^a-z0-9]+/),...words(text)].map(w=>w.slice(0,2)));
        prefixes.set(c, keys);
      }
      const all = new Set(keys);
      for (const name of row.instructors ?? []) {
        for (const word of normalize(name).split(" ")) all.add(word.slice(0,2));
      }
      for (const key of all) {
        if (!/^[a-z]{2}$/.test(key)) continue;
        if (!buckets.has(key)) buckets.set(key,[]);
        buckets.get(key)!.push(row);
      }
    }
    if (at === rows.length) localPrefixes.set(rows,buckets);
    else enqueue();
  }
  function enqueue() {
    if (typeof requestIdleCallback === "function") requestIdleCallback(slice,{timeout:500});
    else setTimeout(slice,20);
  }
  enqueue();
}

/** Prefer real word/prefix matches; broaden spelling only when those are empty. */
export function filterCourseSearch<T extends {courses:Course; instructors?: string[]}>(rows:T[],query:string,scope:SearchScope="all"):T[]{
  const strict=createCourseSearch(query,scope,false);
  const professor = instructorSearch(query);
  const prefix = query.trim().toLowerCase().slice(0,2);
  // Aliases like mgmt → management can change the leading characters.
  const index = /^[a-z]{2}/i.test(query.trim()) && !/\d/.test(query) &&
    words(query)[0]?.startsWith(prefix) ? localPrefixes.get(rows) : null;
  const seq = scope === "all" ? sequenceTargets(query) : undefined;
  const candidates = !seq && index ? (index.get(prefix) ?? []) as T[] : rows;
  const exact=candidates.filter(row=>strict(row.courses) || (scope === "all" && row.instructors?.some(professor)));
  if(exact.length || !canBroadenCourseSearch(query,scope))return exact;
  const tolerant=createCourseSearch(query,scope);
  const courses = rows.filter(row=>tolerant(row.courses));
  if (courses.length || scope !== "all") return courses;
  // A typed name can contain a typo, but this only broadens search results.
  // The actual profile and its ratings are still matched independently.
  const similarName = instructorSearch(query, true);
  return rows.filter(row => row.instructors?.some(similarName));
}

const titleWordCache = new WeakMap<Course, string[]>();
function courseTitleWords(course: Course): string[] {
  let cached = titleWordCache.get(course);
  if (!cached) {
    cached = words(course.title);
    titleWordCache.set(course, cached);
  }
  return cached;
}

/**
 * Lower score = stronger match to the typed query:
 * 0: exact title match (e.g. "GENETICS", "ORGANIC CHEMISTRY")
 * 1: title starts with the query words (e.g. "ORGANIC CHEMISTRY I/LAB")
 * 2: title contains all query words (e.g. "ENVIRONMENTAL ORGANIC CHEMISTRY", "HONORS IN GENETICS")
 * 3: title contains query as a prefix/phrase (e.g. "GENETIC COUNSELING")
 * 4: subject-only, fuzzy typo, or instructor match
 */
export function courseSearchTier(course: Course, query: string): number {
  const q = query.trim().toLowerCase();
  const qWords = words(query);
  if (!q || !qWords.length) return 0;
  const seq = sequenceTargets(query);
  if (seq) {
    const hit = seq.find(t => course.subject_code === t.subject && course.course_number === t.number);
    if (hit) return hit.tier;
  }
  const tWords = courseTitleWords(course);
  if (tWords.length === qWords.length && qWords.every((w, i) => tWords[i] === w)) return 0;
  if (tWords.length > qWords.length && qWords.every((w, i) => tWords[i] === w)) return 1;
  if (qWords.every(qw => tWords.includes(qw))) return 2;
  if (phraseAtWord(course.title.toLowerCase(), q) || qWords.every(qw => tWords.some(tw => tw.startsWith(qw) || (qw.length >= 5 && tw.length >= 5 && qw.startsWith(tw))))) return 3;
  return 4;
}

/** Stable sort by match relevance while preserving rating/GPA order within each tier. */
export function rankBySearchRelevance<T extends { courses: Course }>(rows: T[], query: string): T[] {
  if (rows.length < 2 || !query.trim()) return rows;
  const tiers = new Map<Course, number>();
  const getTier = (course: Course) => {
    let tier = tiers.get(course);
    if (tier === undefined) {
      tier = courseSearchTier(course, query);
      tiers.set(course, tier);
    }
    return tier;
  };
  return [...rows].sort((a, b) => getTier(a.courses) - getTier(b.courses));
}

export function sortSectionsByRating(sections: SectionWithCourse[], tieBreak?: (a: SectionWithCourse, b: SectionWithCourse) => number): SectionWithCourse[] {
  const score = (section: SectionWithCourse) => {
    const rating = section.professorRating;
    return rating && rating.confidence >= 0.72 && rating.match_method !== "none" && (rating.num_ratings ?? 0) > 0 ? rating.avg_rating ?? -1 : -1;
  };
  return [...sections].sort((a, b) => score(b) - score(a)
    || (score(a) >= 0 ? (b.professorRating?.num_ratings ?? 0) - (a.professorRating?.num_ratings ?? 0) : 0)
    || (tieBreak?.(a, b) ?? 0));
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
  const parts = courseNumberParts(q.toLowerCase());
  if (parts) return `and(subject_code.eq.${parts.subject},course_number.eq.${parts.number})`;
  const seq = sequenceTargets(q);
  if (seq) return seq.map(t => `and(subject_code.eq.${t.subject},course_number.eq.${t.number})`).join(",");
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
