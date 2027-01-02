import { sectionRating } from "./sectionProfiles";
import { supabase } from "./supabase";
import type { Course, ProfessorRmpMatch, Section, SectionWithCourse, Watch } from "../types/db";
import type { Term } from "./term";
import { checkConflict, type ScheduleBlock } from "./schedule";
import { militaryToMinutes } from "./time";
import { listWatches } from "./watches";
import { applyAvailability, filterByAvailability, getAvailability, getSearchAvailability, recentFilterSeats, verifyAvailability, type AvailabilityFilter } from "./availability";
import { byCatalogOrder, courseSearchFilter, matchesCatalogFilters, filterCourseSearch, rankBySearchRelevance, canBroadenCourseSearch, matchesProfessorFilters, sortSectionsByRating, type SearchScope } from "./courseSearch";
import { filterAndSortByGpa, loadGradeSummaries } from "./gradeSummaries";
import { loadProfessorRatings } from "./professorRatings";
import { cachedIndex, cachedBrowseOrder, cachedSectionSnapshot, cachedCourseSnapshot, warmCatalogSnapshot, joinCatalogLoad, catalogLoading } from "./catalogSnapshot";
import { sectionWithCourse } from "./sectionListings";

const COURSE_COLUMNS = "id,term_year,term_code,campus,subject_code,subject_description,course_number,title,credits,core_codes,updated_at,course_string:raw->>courseString,section_listings:raw->section_listings";
const SEARCH_SECTION_COLUMNS = "id,course_id,term_year,term_code,index_number,section_number,instructors,open,meeting_times,comments,updated_at";
type CourseWithSections = Course & { sections: Section[] };
const catalogCache = new Map<string, { expiresAt: number; courses: CourseWithSections[]; complete: boolean }>();

// Real values SOC uses for meeting_times[].campus on the NB campus (verified
// against a live courses.json pull): "BUSCH", "COLLEGE AVENUE",
// "DOUGLAS/COOK", "DOWNTOWN NB", "LIVINGSTON", "OFF CAMPUS", "ONLINE",
// "STUDY ABROAD", plus "" (unspecified) for some non-instructional rows.
// "ASYNCHRONOUS" isn't a SOC value -- it's synthetic, see isAsyncMeeting().
export { LOCATION_OPTIONS } from "./campus";
const ASYNC_LOCATION_VALUE = "ASYNCHRONOUS";

// Verified against a live pull of the real Fall 2026 catalog rather than
// assumed: exactly these values (plus null, handled separately -- some
// courses genuinely have no fixed credit value) actually occur. Heavily
// weighted toward 3 and 4, but 0-credit and 6-credit are common enough
// (54 and 30 courses respectively, of ~900 total) to be worth a real
// option rather than lumping them into "other".
export const CREDITS_OPTIONS: number[] = [0, 1, 1.5, 2, 2.5, 3, 4, 6];

export type SearchFilters = {
  term: Term;
  availability?: AvailabilityFilter;
  query?: string; // free text: title, subject name, subject/course number, or a core code
  searchScope?: SearchScope;
  subjectCode?: string;
  coreCodes?: string[]; // any selected core, combined with subject and other filters
  minRating?: number; // 0-5, only applied to sections with a confident RMP match
  minRatingCount?: number;
  minGpa?: number;
  minGradeCount?: number;
  sortByGpa?: boolean;
  includeUnratedWhenFiltering?: boolean; // if minRating is set, whether "no confident match" still passes
  requireRmpMatch?: boolean; // drop any section whose professor has no confident RMP match at all
  sortByRating?: boolean; // highest-rated professor first; unrated/no-match sections sink to the bottom
  locations?: string[]; // values from LOCATION_OPTIONS, OR'd together against a section's meeting_times
  credits?: number; // exact match against Course.credits -- CREDITS_OPTIONS above
  hideScheduleConflicts?: boolean;
  mySchedule?: ScheduleBlock[];
  travelBufferMinutes?: number; // also flag a same-day, different-campus gap smaller than this as a conflict
  days?: string[]; // M/T/W/H/F/S/U -- every one of a section's real meeting days must be in this set
  earliestStart?: string; // "HHMM" 24h -- no meeting may start before this
  latestEnd?: string; // "HHMM" 24h -- no meeting may end after this
};

/**
 * SOC has no dedicated "synchronous"/"asynchronous" field. Verified against
 * live data instead: online meetings that have an actual scheduled day/time
 * are synchronous (e.g. cross-institution CourseShare lectures held over
 * video at a fixed time); online meetings with no day/time at all are
 * asynchronous. That gap is the signal this uses.
 */
function isAsyncMeeting(m: { campus: string | null; day: string | null }): boolean {
  return (m.campus ?? "").toUpperCase() === "ONLINE" && !m.day;
}

function matchesLocation(section: SectionWithCourse, selected: string[]): boolean {
  return selected.some((loc) =>
    loc === ASYNC_LOCATION_VALUE
      ? section.meeting_times.some(isAsyncMeeting)
      : section.meeting_times.some((m) => (m.campus ?? "").toUpperCase() === loc),
  );
}

/**
 * True unless some *real* meeting (one with an actual day -- an async
 * online meeting has none, and never fails a day/time check on its own,
 * same philosophy as isAsyncMeeting/checkConflict) falls on a day outside
 * `days` (when `days` is non-empty) or outside the [earliestStart,
 * latestEnd] window (when either bound is set). Every real meeting has to
 * fit, not just one -- a MWF class shouldn't pass a "Tue/Thu only" filter
 * just because it also happens to not meet on, say, Saturday.
 */
function matchesDayAndTime(
  section: SectionWithCourse,
  days: Set<string>,
  earliestStart: string | null,
  latestEnd: string | null,
): boolean {
  const earliestMin = earliestStart ? militaryToMinutes(earliestStart) : null;
  const latestMin = latestEnd ? militaryToMinutes(latestEnd) : null;

  for (const mt of section.meeting_times) {
    if (!mt.day) continue;
    if (days.size > 0 && !days.has(mt.day)) return false;
    const start = militaryToMinutes(mt.start);
    const end = militaryToMinutes(mt.end);
    if (earliestMin != null && start != null && start < earliestMin) return false;
    if (latestMin != null && end != null && end > latestMin) return false;
  }
  return true;
}

function normalizeInstructorName(raw: string): string {
  return raw.trim().toLowerCase();
}

// A ranked browse already resolves every instructor in this immutable
// catalog. Reuse that exact mapping for filters and Snipes. Replacing the
// catalog creates new section objects, so old ratings expire with it.
const ratedSections = new WeakMap<SectionWithCourse, SectionWithCourse>();
async function attachRatings(sections: SectionWithCourse[], signal?: AbortSignal, required = false): Promise<SectionWithCourse[]> {
  if (sections.length && ratedSections.has(sections[0])) {
    const rated = sections.map(section => ratedSections.get(section));
    if (rated.every((row): row is SectionWithCourse => row !== undefined)) return rated;
  }
  const names: string[] = [];
  for (const section of sections) {
    for (const name of section.instructors) names.push(normalizeInstructorName(name));
  }
  if (!names.length) return sections;
  const ratings = await loadProfessorRatings(names, signal).catch(error => {
    signal?.throwIfAborted();
    if (required) throw error;
    return null;
  });
  return sections.map(section => {
    const professorRatings = section.instructors.map(name => sectionRating(
      section.term_year, section.term_code, section.courses.course_string, name, ratings?.get(normalizeInstructorName(name))
    ));
    let professorRating: ProfessorRmpMatch | null = null;
    for (const match of professorRatings) {
      if (match?.num_ratings && (!professorRating || (match.avg_rating ?? 0) > (professorRating.avg_rating ?? 0))) professorRating = match;
    }
    const rated = { ...section, professorRating, professorRatings, ratingsUnavailable: !ratings };
    if (ratings) ratedSections.set(section, rated);
    return rated;
  });
}

// Only retain metadata from the active immutable snapshot. A refreshed
// catalog gets a different key. Live seat values never enter this cache.
const recentSearches = new WeakMap<SectionWithCourse[], Map<string, SectionWithCourse[]>>();

export async function searchCourses(filters: SearchFilters, signal: AbortSignal, onPreview?: (sections: SectionWithCourse[], incomplete?: boolean) => void, onUsedSnapshot?: () => void, options?: { reuseRecentSeats: boolean }): Promise<SectionWithCourse[]> {
  signal.throwIfAborted();
  const { term, availability, mySchedule, ...criteria } = filters;
  const recentSeats = options?.reuseRecentSeats ? recentFilterSeats(term) : null;
  const seats = (options?.reuseRecentSeats ? getSearchAvailability(term, signal) : getAvailability(term, signal)).catch(() => null);
  if (!cachedSectionSnapshot(term) && !/^\d{4,6}$/.test(filters.query?.trim() ?? "")) {
    await joinCatalogLoad(term, signal);
  }
  // Give literal title hits a head start without scanning large JSON listings.
  // Never use a partial page for final counts, empty states or the shared cache.
  const title = filters.query?.trim();
  if (onPreview && !cachedSectionSnapshot(term) && catalogLoading(term) &&
      title && /^[a-z][a-z ]{3,}$/i.test(title) && (!filters.searchScope || filters.searchScope === "all") &&
      !filters.coreCodes?.length && !filters.sortByGpa && !filters.minGradeCount && filters.minGpa == null) {
    const preview = await matchSections(filters, signal, null, true).catch(() => []);
    signal.throwIfAborted();
    if (preview.length && !cachedSectionSnapshot(term)) {
      const live = await seats;
      signal.throwIfAborted();
      if (!cachedSectionSnapshot(term) && (live || !availability || availability === "all")) {
        const visible = filterByAvailability(applyAvailability(preview, live), availability);
        if (visible.length) {
          onPreview(visible, true);
          // Let the shared download finish instead of immediately repeating
          // the search against Supabase. Fall back if it fails or hangs.
          await joinCatalogLoad(term, signal, 4000);
        }
      }
    }
  }
  const snapshot = cachedSectionSnapshot(term);
  if (snapshot) onUsedSnapshot?.();
  const key = JSON.stringify([criteria, filters.hideScheduleConflicts ? mySchedule : undefined]);
  const cache = snapshot && recentSearches.get(snapshot);
  const hit = cache?.get(key);
  const rows = hit ?? await matchSections(filters, signal, snapshot);
  signal.throwIfAborted();
  if (snapshot && !hit && !rows.some(s => s.ratingsUnavailable)) {
    const entries = recentSearches.get(snapshot) ?? new Map<string, SectionWithCourse[]>();
    entries.set(key, rows);
    // Bound memory even for repeated whole-catalog GPA and rating sorts.
    let size = 0;
    for (const value of entries.values()) size += value.length;
    while (entries.size > 8 || size > 24_000) {
      const oldest = entries.keys().next().value!;
      size -= entries.get(oldest)!.length;
      entries.delete(oldest);
    }
    recentSearches.set(snapshot, entries);
  }
  if (!recentSeats && (!availability || availability === "all")) onPreview?.(snapshot ? rows : applyAvailability(rows, null));
  const live = await seats;
  signal.throwIfAborted();
  if (live && availability && availability !== "all") {
    return applyAvailability(rows.filter(row => live.openIndexes.has(row.index_number) === (availability === "open")), live);
  }
  return filterByAvailability(applyAvailability(rows, live), availability);
}

async function matchSections(filters: SearchFilters, signal: AbortSignal, snapshot: SectionWithCourse[] | null, titlePreview = false): Promise<SectionWithCourse[]> {
  const { term, query } = filters;
  const q = query?.trim();
  const gradeMode = !!filters.minGradeCount || filters.minGpa != null || filters.sortByGpa;
  const gradeSummaryRequest = gradeMode ? loadGradeSummaries() : null;
  // Handle the promise immediately if the catalog request fails first.
  void gradeSummaryRequest?.catch(() => {});

  let sections: SectionWithCourse[];

  const scope = filters.searchScope ?? "all";
  if (snapshot) {
    sections = snapshot;
    if (scope === "all" && q && /^\d{4,6}$/.test(q)) {
      const exact = cachedIndex(term, q);
      sections = exact ? [exact] : [];
    }
  } else if (scope === "all" && q && /^\d{4,6}$/.test(q)) {
    // Looks like an index number (real ones run 4-6 digits -- e.g. 17843,
    // 21069) rather than a 1-3 digit subject/course number below. Index
    // numbers live on *sections*, not courses, so the courses-table query
    // in the branch below can never match one no matter how it's built --
    // searching sections directly here is the only path that actually
    // works. Exact match only: someone typing a real index number wants
    // that exact section, not a fuzzy list.
    const { data: sectionRows, error: sectionsErr } = await supabase
      .from("sections")
      .select(`*, courses(${COURSE_COLUMNS})`)
      .eq("term_year", term.year)
      .eq("term_code", term.code)
      .eq("index_number", q)
      .abortSignal(signal);
    if (sectionsErr) throw sectionsErr;
    sections = ((sectionRows ?? []) as (Section & { courses: Course })[]).map((row) => sectionWithCourse(row, row.courses));
  } else {
    const buildCourseQuery = () => {
      let courseQuery = supabase.from("courses").select(`${COURSE_COLUMNS}, sections(${SEARCH_SECTION_COLUMNS})`, gradeMode ? { count: "exact" } : undefined)
        .eq("term_year", term.year).eq("term_code", term.code);
      if (filters.credits != null) courseQuery = courseQuery.or(`credits.eq.${filters.credits},raw->listing_credits.cs.[${filters.credits}]`);
      if (filters.subjectCode) courseQuery = courseQuery.eq("subject_code", filters.subjectCode);
      if (filters.coreCodes?.length) courseQuery = courseQuery.or(filters.coreCodes.map(code => courseSearchFilter(code, "core")).join(","));
      if (q) courseQuery = titlePreview ? courseQuery.ilike("title", `%${q}%`) : courseQuery.or(courseSearchFilter(q, scope));
      return courseQuery;
    };

    let courses: CourseWithSections[];
    const key = JSON.stringify([term, q, scope, filters.credits, filters.subjectCode, filters.coreCodes]);
    const cached = titlePreview ? undefined : catalogCache.get(key);
    if (cached && cached.expiresAt > Date.now() && (!gradeMode || cached.complete)) courses = cached.courses;
    else if (gradeMode) {
      // GPA filtering/ranking must include matching courses beyond the old
      // first-200 limit. Cache public catalog details briefly; seat status
      // is still checked with Rutgers on every refresh below.
      const first = await buildCourseQuery().order("id").range(0, 999).abortSignal(signal);
      if (first.error) throw first.error;
      courses = (first.data ?? []) as CourseWithSections[];
      if (first.count != null) {
        const offsets = Array.from({ length: Math.max(0, Math.ceil(first.count / 1000) - 1) }, (_, i) => (i + 1) * 1000);
        for (let i = 0; i < offsets.length; i += 4) {
          const pages = await Promise.all(offsets.slice(i, i + 4).map(async offset => {
            const { data, error } = await buildCourseQuery().order("id").range(offset, offset + 999).abortSignal(signal);
            if (error) throw error;
            return (data ?? []) as CourseWithSections[];
          }));
          courses.push(...pages.flat());
        }
      } else if (courses.length === 1000) {
        // Keep pagination correct if a compatible API omits count headers.
        for (let offset = 1000; ; offset += 1000) {
          const { data, error } = await buildCourseQuery().order("id").range(offset, offset + 999).abortSignal(signal);
          if (error) throw error;
          courses.push(...((data ?? []) as CourseWithSections[]));
          if (!data || data.length < 1000) break;
        }
      }
      signal.throwIfAborted();
    } else {
      const { data, error } = await buildCourseQuery().limit(titlePreview ? 12 : 200).abortSignal(signal);
      if (error) throw error;
      courses = (data ?? []) as CourseWithSections[];
    }
    if (!titlePreview && !signal.aborted && courses !== cached?.courses) {
      if (catalogCache.size >= 4) catalogCache.delete(catalogCache.keys().next().value!);
      catalogCache.set(key, { courses, complete: Boolean(gradeMode) || courses.length < 200, expiresAt: Date.now() + 5 * 60_000 });
    }
    sections = courses.flatMap((c) => (c.sections ?? []).map((s) => sectionWithCourse(s, c)));
  }

  // The database's literal search cannot recover a typo. Reuse the shared
  // compact catalog on a cold miss, rather than downloading it for every key.
  if(!titlePreview && !snapshot && sections.length===0 && q && canBroadenCourseSearch(q,scope)){
    await new Promise<void>((resolve,reject)=>{
      const cancel=()=>reject(signal.reason ?? new DOMException("Search cancelled","AbortError"));
      signal.addEventListener("abort",cancel,{once:true});
      if(signal.aborted){cancel();signal.removeEventListener("abort",cancel);return;}
      warmCatalogSnapshot(term).then(resolve,()=>reject(new Error("Couldn't load matching courses. Please try again.")))
        .finally(()=>signal.removeEventListener("abort",cancel));
    });
    signal.throwIfAborted();
    sections=cachedSectionSnapshot(term) ?? sections;
  }

  if (filters.credits != null) sections = sections.filter((section) => section.courses.credits === filters.credits);
  if (filters.subjectCode || filters.coreCodes?.length) sections = sections.filter(section => matchesCatalogFilters(section.courses, filters));
  if (q && !(scope === "all" && /^\d{4,6}$/.test(q))) {
    sections = filterCourseSearch(sections,q,scope);
  }
  const gradeSummaries = gradeSummaryRequest ? await gradeSummaryRequest : null;
  if (gradeSummaries) sections = filterAndSortByGpa(sections, gradeSummaries, filters.minGpa, false, filters.minGradeCount);

  if (filters.locations && filters.locations.length > 0) {
    sections = sections.filter((s) => matchesLocation(s, filters.locations!));
  }

  if ((filters.days && filters.days.length > 0) || filters.earliestStart || filters.latestEnd) {
    const daySet = new Set(filters.days ?? []);
    sections = sections.filter((s) =>
      matchesDayAndTime(s, daySet, filters.earliestStart ?? null, filters.latestEnd ?? null),
    );
  }

  if (filters.hideScheduleConflicts && filters.mySchedule?.length) {
    sections = sections.filter((s) => {
      const sectionCourseKey = `${s.courses.subject_code}:${s.courses.course_number}`;
      return !checkConflict(s.meeting_times, filters.mySchedule!, sectionCourseKey, filters.travelBufferMinutes);
    });
  }

  sections = await attachRatings(sections, signal, !!(filters.minRating || filters.minRatingCount || filters.requireRmpMatch));

  if (filters.minRating != null || filters.minRatingCount || filters.requireRmpMatch)
    sections = sections.filter(section => matchesProfessorFilters(section, filters));
  if (filters.sortByRating || filters.sortByGpa) sections = sortSectionsByRating(sections);
  if (gradeSummaries && filters.sortByGpa) sections = filterAndSortByGpa(sections, gradeSummaries, undefined, true);
  // Keep exact and stronger title matches ahead of research, honors, or subject-only
  // listings while preserving RMP/GPA order within each relevance tier.
  if (q && scope === "all" && !/^\d{4,6}$/.test(q)) sections = rankBySearchRelevance(sections, q);

  return sections;
}

const rankedCatalogs = new WeakMap<SectionWithCourse[], SectionWithCourse[]>();

/**
 * A bounded default for Search's empty state, including the chosen
 * availability. Status always
 * comes from Rutgers, never the cached database flag. Closed browsing
 * advances through bounded pages until it has enough verified matches.
 * Rank the complete warm catalog before choosing the first 24 rows.
 */
export async function browseSections(term: Term, signal: AbortSignal, sortByRating = false, availability: AvailabilityFilter = "all", onPreview?: (sections: SectionWithCourse[]) => void, onUsedSnapshot?: () => void, options?: { reuseRecentSeats: boolean }): Promise<SectionWithCourse[]> {
  const recentSeats = options?.reuseRecentSeats ? recentFilterSeats(term) : null;
  const availabilityRequest = (options?.reuseRecentSeats ? getSearchAvailability(term, signal) : getAvailability(term, signal)).catch(() => null);
  if (!cachedSectionSnapshot(term)) await joinCatalogLoad(term, signal);
  // Break rating ties in catalog order without sorting the entire semester twice.
  const snapshot = sortByRating ? cachedSectionSnapshot(term) : cachedBrowseOrder(term);
  if (snapshot) {
    onUsedSnapshot?.();
    let ordered = snapshot;
    if (sortByRating) {
      const prior = rankedCatalogs.get(snapshot);
      if (prior) ordered = prior;
      else {
        const rated = await attachRatings(snapshot, signal);
        signal.throwIfAborted();
        ordered = sortSectionsByRating(rated, byCatalogOrder);
        if (!rated.some(s => s.ratingsUnavailable)) {
          rankedCatalogs.set(snapshot, ordered);
        }
      }
    }
    if (availability === "all") {
      const first = ordered.slice(0, 24);
      const sections = sortByRating ? first : await attachRatings(first, signal);
      signal.throwIfAborted();
      if (!recentSeats) onPreview?.(applyAvailability(sections, null));
      const live = await availabilityRequest;
      signal.throwIfAborted();
      return applyAvailability(sections, live);
    }
    const live = await availabilityRequest;
    signal.throwIfAborted();
    if (!live) throw new Error("Could not verify seats with Rutgers");
    const selected: SectionWithCourse[] = [];
    for (const section of ordered) {
      if (live.openIndexes.has(section.index_number) === (availability === "open")) selected.push(section);
      if (selected.length === 24) break;
    }
    return applyAvailability(sortByRating ? selected : await attachRatings(selected, signal), live);
  }
  const live = availability === "all" ? null : await availabilityRequest;
  if (availability !== "all" && !live) { signal.throwIfAborted(); throw new Error("Could not verify seats with Rutgers"); }
  const candidates = [...(live?.openIndexes ?? [])].slice(0, 200);
  if (availability === "open" && candidates.length === 0) return [];
  let sections: SectionWithCourse[] = [];
  const pageSize = availability === "closed" ? 100 : 24;
  for (let offset = 0; sections.length < 24; offset += pageSize) {
    let query = supabase.from("sections").select(`*, courses(${COURSE_COLUMNS})`)
      .eq("term_year", term.year).eq("term_code", term.code).order("id");
    if (availability === "open") query = query.in("index_number", candidates);
    const { data: rows, error } = await query.range(offset, offset + pageSize - 1).abortSignal(signal);
    if (error) throw error;
    const verified = ((rows ?? []) as (Section & { courses: Course })[]).map(row => ({
      ...sectionWithCourse(row, row.courses), open: live ? live.openIndexes.has(row.index_number) : null, availabilityCheckedAt: live?.checkedAt ?? null,
    }));
    sections.push(...filterByAvailability(verified, availability));
    if (!rows || rows.length < pageSize) break;
  }
  sections = sections.slice(0, 24);

  sections = await attachRatings(sections, signal);
  if (sortByRating) sections = sortSectionsByRating(sections);
  signal.throwIfAborted();
  if (availability === "all") onPreview?.(applyAvailability(sections, null));
  const checked = await availabilityRequest;
  signal.throwIfAborted();
  sections = applyAvailability(sections, checked);

  return sections;
}

/** All sections for one course, with RMP ratings attached — used by CourseDetailPage. */
export async function getCourseSections(courseId: string, preview?: (rows: SectionWithCourse[]) => void): Promise<SectionWithCourse[]> {
  const cached = cachedCourseSnapshot(courseId);
  if (cached) {
    const sections = cached.sections.map(section => sectionWithCourse(section, cached))
      .sort((a, b) => a.section_number.localeCompare(b.section_number));
    const live = getAvailability({ year: cached.term_year, code: cached.term_code }).catch(() => null);
    const rated = await attachRatings(sections);
    preview?.(applyAvailability(rated, null));
    return applyAvailability(rated, await live);
  }
  const [{ data: course, error: courseErr }, { data: sectionRows, error: sectionsErr }] = await Promise.all([
    supabase.from("courses").select(COURSE_COLUMNS).eq("id", courseId).single(),
    supabase.from("sections").select("*").eq("course_id", courseId).order("section_number", { ascending: true }),
  ]);
  if (courseErr) throw courseErr;
  if (sectionsErr) throw sectionsErr;

  let sections: SectionWithCourse[] = (sectionRows ?? []).map((s) => sectionWithCourse(s as Section, course as Course));

  const availabilityRequest = verifyAvailability(sections);
  preview?.(applyAvailability(sections, null));
  sections = await attachRatings(sections);
  const verified = await availabilityRequest;
  return sections.map((section, i) => ({ ...section, open: verified[i].open, availabilityCheckedAt: verified[i].availabilityCheckedAt }));
}

/**
 * One section's full detail by index number -- what RegisterPage needs.
 * Reached two ways: an in-app tap (SectionRow's "Open WebReg" button,
 * which now threads its section's own term through the URL) and a push
 * notification's direct link (backend/lib/pollOnce.ts and web/api/poll.ts
 * now do the same). `term`, when given, is an exact filter.
 *
 * `term` is still optional -- and the fallback below still matters -- for
 * a notification someone left unread from before this term-threading fix
 * shipped, or any other link that genuinely doesn't have one. Without an
 * exact term, Rutgers reusing index-number ranges each term becomes a real
 * risk once more than one term is actually active at once (which the
 * Search term picker now makes an everyday case, not just theoretical):
 * this took "whichever term has this index number most recently," which
 * could show a completely different class's professor/time/campus than
 * the one actually being registered for. Exact term match removes that
 * risk entirely for every path that has one to give.
 */
export async function getSectionByIndex(indexNumber: string, term?: Term): Promise<SectionWithCourse | null> {
  const cached = term && cachedIndex(term, indexNumber);
  if (cached && term) {
    const [rated, live] = await Promise.all([attachRatings([cached]), getAvailability(term).catch(() => null)]);
    return applyAvailability(rated, live)[0];
  }
  let query = supabase.from("sections").select(`*, courses(${COURSE_COLUMNS})`).eq("index_number", indexNumber);
  query = term
    ? query.eq("term_year", term.year).eq("term_code", term.code)
    : query.order("term_year", { ascending: false }).order("term_code", { ascending: false });
  const { data, error } = await query.limit(1).maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const row = data as Section & { courses: Course };
  let section: SectionWithCourse = sectionWithCourse(row, row.courses);

  const availabilityRequest = verifyAvailability([section]);
  [section] = await attachRatings([section]);
  const [verified] = await availabilityRequest;
  return { ...section, open: verified.open, availabilityCheckedAt: verified.availabilityCheckedAt };

}

export type WatchedSection = { watch: Watch; section: SectionWithCourse | null };

/**
 * Every current watch, each joined with its full section+course+RMP-rating
 * data so the Snipes tab can render with the same SectionRow used
 * everywhere else instead of a bare term/index/status line. `section` is
 * null for a watch whose index no longer exists in the cached catalog
 * (rare, but a dropped/renumbered section shouldn't crash the whole page).
 */
export async function getWatchedSections(mode: "live" | "planning" = "live"): Promise<WatchedSection[]> {
  const watches = await listWatches(mode === "planning");
  if (watches.length === 0) return [];

  // Watches can in principle span more than one term, so group and query
  // per term rather than assuming they're all the same one.
  const byTerm = new Map<string, Watch[]>();
  for (const w of watches) {
    const key = `${w.term_year}:${w.term_code}`;
    const group = byTerm.get(key);
    if (group) group.push(w);
    else byTerm.set(key, [w]);
  }

  const sections = (await Promise.all([...byTerm.values()].map(async group => {
    const term = { year: group[0].term_year, code: group[0].term_code };
    // Planning includes both open and closed sections and never displays live seats.
    const live = mode === "live" ? getAvailability(term).catch(() => null) : null;
    // If the app is already restoring the catalog, use the time while
    // live seats load to avoid a second watch-metadata download.
    if (!cachedSectionSnapshot(term)) await joinCatalogLoad(term, new AbortController().signal);
    const found: SectionWithCourse[] = [];
    const missing: string[] = [];
    for (const w of group) {
      const cached = cachedIndex(term, w.index_number);
      if (cached) found.push(cached);
      else missing.push(w.index_number);
    }
    // Bound URL length even for very large watch lists.
    for (let i = 0; i < missing.length; i += 100) {
      const { data, error } = await supabase.from("sections").select(`*, courses(${COURSE_COLUMNS})`)
        .eq("term_year", term.year).eq("term_code", term.code).in("index_number", missing.slice(i, i + 100));
      if (error) throw error;
      for (const row of (data ?? []) as (Section & { courses: Course })[]) found.push(sectionWithCourse(row, row.courses));
    }
    return applyAvailability(await attachRatings(found), await live);
  }))).flat();
  const sectionByKey = new Map(sections.map((s) => [`${s.term_year}:${s.term_code}:${s.index_number}`, s]));
  return watches.map((w) => ({
    watch: w,
    section: sectionByKey.get(`${w.term_year}:${w.term_code}:${w.index_number}`) ?? null,
  }));
}
