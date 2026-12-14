import { useCallback, useEffect, useRef, useState } from "react";
import { useSeatRefresh } from "../lib/useSeatRefresh";
import { useLocation, useNavigate } from "react-router-dom";
import { browseSections, searchCourses } from "../lib/courses";
import { guessCurrentTerm, loadTermPreference, saveTermPreference, termKey, termLabel, termOptions, type Term } from "../lib/term";
import { addWatch, listWatches, removeWatch } from "../lib/watches";
import {
  getActiveSchedule,
  listSchedules,
  setActiveScheduleId as persistActiveScheduleId,
  type ScheduleBlock,
  type ScheduleSet,
} from "../lib/schedule";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { parseTimeToMilitary } from "../lib/time";
import { SectionRow } from "../components/SectionRow";
import { NotificationPrompt } from "../components/NotificationPrompt";
import { EmptyState } from "../components/EmptyState";
import { PullToRefreshIndicator } from "../components/PullToRefreshIndicator";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { usePullToRefresh } from "../lib/usePullToRefresh";
import type { SectionWithCourse } from "../types/db";
import { CourseFilters, DEFAULT_COURSE_FILTERS, activeFilterCount, type CourseFilterValues } from "../components/CourseFilters";
import { getCatalogOptions, type CatalogOptions } from "../lib/catalogOptions";
import { cachedCatalogSnapshot, warmCatalogSnapshot } from "../lib/catalogSnapshot";
import { loadGradeSummaries } from "../lib/gradeSummaries";
import { PageHeader } from "../components/PageHeader";
import { TargetIcon } from "../components/icons";

function sectionLabel(section: SectionWithCourse): string {
  return `${section.courses.subject_code}:${section.courses.course_number} sec ${section.section_number}`;
}

const TERM_OPTIONS = termOptions();
const SECTION_BATCH_SIZE = 40;

export function SearchPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // A real, user-controlled term instead of a single hardcoded guess --
  // see lib/term.ts's termOptions() comment for why: the old version
  // locked the whole app to whatever guessCurrentTerm() returned, with no
  // way to search or snipe any other term, which meant Spring was entirely
  // unreachable during exactly the Nov-Dec window its own registration
  // rush happens in. Falls back to the last term explicitly picked here
  // (if it's still current) before guessing fresh.
  const [term, setTerm] = useState<Term>(() => loadTermPreference() ?? guessCurrentTerm());
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<CourseFilterValues>(DEFAULT_COURSE_FILTERS);
  const [catalogVersion, setCatalogVersion] = useState(0);
  useEffect(() => {
    let active = true;
    // Start the shared GPA request before cards mount, not after the search.
    void loadGradeSummaries().catch(() => {});
    const warm = (force = false) => {
      void warmCatalogSnapshot(term, force).then(() => { if (active) setCatalogVersion(value => value + 1); }).catch(() => {});
    };
    warm();
    const interval = setInterval(() => { if (document.visibilityState === "visible") warm(true); }, 4 * 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") warm(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; clearInterval(interval); document.removeEventListener("visibilitychange", onVisible); };
  }, [term]);
  const { availability, subjectCode, coreCodes, minRating, minRatingCount, creditsFilter, includeUnrated, requireRmpMatch,
    sortByRating, minGpa, minGradeCount, sortByGpa, locations, filterDays, earliestStartText, latestEndText, hideConflicts, travelBuffer } = filters;
  const [catalogOptions, setCatalogOptions] = useState<CatalogOptions>({ subjects: [], cores: [] });
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState(false);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setOptionsLoading(true); setOptionsError(false);
    getCatalogOptions(term, request.signal).then(options => {
      if (!request.signal.aborted) setCatalogOptions(options);
    }).catch(() => { if (!request.signal.aborted) { setOptionsError(true); setCatalogOptions({ subjects: [], cores: [] }); } })
      .finally(() => { if (!request.signal.aborted) setOptionsLoading(false); });
    return () => request.abort();
  }, [term, optionsAttempt]);
  const [schedules, setSchedules] = useState<ScheduleSet[]>([]);
  const [activeScheduleId, setActiveScheduleId] = useState("");
  const [mySchedule, setMySchedule] = useState<ScheduleBlock[]>([]);
  const [scheduleName, setScheduleName] = useState("");
  const [results, setResults] = useState<SectionWithCourse[]>([]);
  const [visibleCount, setVisibleCount] = useState(SECTION_BATCH_SIZE);
  const [watchedIndexes, setWatchedIndexes] = useState<Set<string>>(new Set());
  const [watchIdByIndex, setWatchIdByIndex] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const updateFilters = useCallback((patch: Partial<CourseFilterValues>) => {
    if (patch.availability !== undefined || patch.minGradeCount !== undefined || patch.minGpa !== undefined || patch.sortByGpa !== undefined) {
      searchRequest.current?.abort();
      setResults([]);
      setLoading(true);
    }
    setFilters(previous => ({ ...previous, ...patch }));
  }, []);

  const hasAnyFilter = query.trim() !== "" || activeFilterCount(filters) > 0;
  const hasSearchConstraints = sortByGpa || query.trim() !== "" || activeFilterCount(filters) > Number(availability !== "all");

  const latestWatchRead = useRef(0);
  const watchTotal = useRef<number | null>(null);
  const visibleTerm = useRef(term);
  const refreshWatches = useCallback(async () => {
    if (visibleTerm.current !== term) return;
    const read = ++latestWatchRead.current;
    const watches = await listWatches().catch(() => null);
    if (read !== latestWatchRead.current) return;
    if (!watches) {
      setError("Couldn’t refresh your snipes. Pull down to retry.");
      return;
    }
    watchTotal.current = watches.length;
    const relevant = watches.filter((w) => w.term_year === term.year && w.term_code === term.code);
    setWatchedIndexes(new Set(relevant.map((w) => w.index_number)));
    setWatchIdByIndex(new Map(relevant.map((w) => [w.index_number, w.id])));
  }, [term]);

  // This tab never unmounts (see App.tsx) -- a plain mount-time effect would
  // only ever run once, missing anything added to My Schedule or changed in
  // Snipes after that first load. Re-syncing on every return to "/" instead
  // means both stay fresh without needing a full app restart, while still
  // not touching query/results state when you're not on this tab.
  useEffect(() => {
    if (pathname !== "/") return;
    setSchedules(listSchedules());
    const active = getActiveSchedule();
    setActiveScheduleId(active.id);
    setMySchedule(active.blocks);
    setScheduleName(active.name);
    refreshWatches();
  }, [pathname, refreshWatches]);

  // Switching which schedule Search checks conflicts against used to mean
  // leaving this tab, changing it in My Schedule, and coming back -- real
  // friction for exactly the case My Schedule's multi-schedule support
  // exists for (your own classes plus a friend's you're sniping for). This
  // lets it happen inline without leaving Search.
  function handleScheduleChange(id: string) {
    persistActiveScheduleId(id);
    const active = getActiveSchedule();
    setActiveScheduleId(active.id);
    setMySchedule(active.blocks);
    setScheduleName(active.name);
    haptic("tap");
  }

  const searchRequest = useRef<AbortController | null>(null);
  const runSearch = useCallback(async () => {
    searchRequest.current?.abort();
    const request = new AbortController();
    searchRequest.current = request;
    setLoading(true);
    setError(null);
    try {
      const preview = (sections: SectionWithCourse[]) => {
        if (!request.signal.aborted) setResults(previous => {
          // A background refresh of the same rows should not hide an active
          // WebReg button. Existing seat timestamps still expire normally.
          const sameRows = previous.length === sections.length && previous.every((section, i) => section.id === sections[i].id);
          return sameRows ? previous : sections;
        });
      };
      const data = !hasSearchConstraints
        ? await browseSections(term, request.signal, sortByRating, availability, preview)
        : await searchCourses({
            term,
            availability,
            query,
            subjectCode: subjectCode || undefined,
            coreCodes: coreCodes.length ? coreCodes : undefined,
            minRating: minRating ?? undefined,
            minRatingCount: minRatingCount || undefined,
            credits: creditsFilter ?? undefined,
            includeUnratedWhenFiltering: includeUnrated,
            requireRmpMatch,
            sortByRating,
            minGpa: minGpa ?? undefined,
            minGradeCount,
            sortByGpa,
            locations: locations.length ? locations : undefined,
            hideScheduleConflicts: hideConflicts,
            mySchedule,
            travelBufferMinutes: travelBuffer,
            days: filterDays.length ? filterDays : undefined,
            // Empty native time controls leave the corresponding bound open.
            earliestStart: parseTimeToMilitary(earliestStartText) ?? undefined,
            latestEnd: parseTimeToMilitary(latestEndText) ?? undefined,
          }, request.signal, preview);
      if (!request.signal.aborted) setResults(data);
    } catch (e) {
      if (!request.signal.aborted) {
        setError(e instanceof Error ? e.message : "Search failed");
      }
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [hasSearchConstraints, term, query, filters, mySchedule]);

  useEffect(() => {
    setVisibleCount(SECTION_BATCH_SIZE);
  }, [query, runSearch]);
  useEffect(() => {
    const handle = setTimeout(runSearch, query.trim() ? cachedCatalogSnapshot(term) ? 60 : 200 : 0);
    return () => {
      clearTimeout(handle);
      searchRequest.current?.abort();
    };
  }, [query, runSearch, catalogVersion]);
  useSeatRefresh(runSearch, pathname === "/");

  const { pull, refreshing, threshold } = usePullToRefresh(
    () => Promise.all([runSearch(), refreshWatches()]).then(() => {}),
    pathname === "/",
  );

  function handleTermChange(key: string) {
    const next = TERM_OPTIONS.find((t) => termKey(t) === key);
    if (!next) return;
    setResults([]);
    setLoading(true);
    visibleTerm.current = next;
    latestWatchRead.current++;
    setWatchIdByIndex(new Map());
    setWatchedIndexes(new Set());
    setTerm(next);
    updateFilters({ subjectCode: "", coreCodes: [] });
    saveTermPreference(next);
  }

  async function toggleWatch(section: SectionWithCourse) {
    const existingId = watchIdByIndex.get(section.index_number);
    if (existingId) {
      await removeWatch(existingId);
      haptic("tap");
      showToast(`Stopped sniping ${sectionLabel(section)}`, "default", {
        label: "Undo",
        onClick: async () => {
          await addWatch(term, section.index_number, section.open);
          haptic("confirm");
          await refreshWatches();
        },
      });
    } else {
      const hadNoWatchesBefore = (watchTotal.current ?? (await listWatches()).length) === 0;
      await addWatch(term, section.index_number, section.open);
      haptic("confirm");
      showToast(`🎯 Sniping ${sectionLabel(section)}`, "success");
      void maybePromptAfterAddingWatch(hadNoWatchesBefore).catch(() => showToast("Check notification permissions in Settings."));
    }
    await refreshWatches();
  }

  return (
    <div>
      <PullToRefreshIndicator pull={pull} refreshing={refreshing} threshold={threshold} />
      <PageHeader title="RUAB Sniper" mark={<TargetIcon />} action={<select
          className="input search-term"
          aria-label="Semester"
          value={termKey(term)}
          onChange={(e) => handleTermChange(e.target.value)}
        >
          {TERM_OPTIONS.map((t) => (
            <option key={termKey(t)} value={termKey(t)}>
              {termLabel(t)}
            </option>
          ))}
        </select>} />
      <NotificationPrompt />
      <CourseFilters query={query} onQueryChange={setQuery} value={filters} onChange={updateFilters}
        options={catalogOptions} optionsLoading={optionsLoading} optionsError={optionsError} onRetryOptions={() => setOptionsAttempt(attempt => attempt + 1)}
        schedules={schedules} activeScheduleId={activeScheduleId} onScheduleChange={handleScheduleChange}
        scheduleName={scheduleName} scheduleBlocks={mySchedule.length} />

      {loading && results.length === 0 ? (
        <div style={{ marginTop: 12 }} role="status" aria-label="Loading courses">
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      ) : (
        loading && <div className="search-progress" role="status" aria-label="Searching" />
      )}
      {error && <p className="error-text">{error}</p>}

      <section className="search-results" aria-label="Course results" aria-busy={loading}>
        {results.length > 0 && (
          <div className="search-results-header">
            <h2>{hasSearchConstraints ? "Search results" : availability === "open" ? "Open sections" : availability === "closed" ? "Closed sections" : "All sections"}</h2>
            <span className="pill search-result-count">
              {results.length > visibleCount ? `${visibleCount} of ` : ""}
              {results.length} {results.length === 1 ? "section" : "sections"}
            </span>
          </div>
        )}
        <div className="section-list">{results.slice(0, visibleCount).map((item) => (
          <SectionRow
            key={item.id}
            section={item}
            isWatched={watchedIndexes.has(item.index_number)}
            checkingSeats={loading}
            onToggleWatch={() => toggleWatch(item)}
            onClick={() => navigate(`/course/${item.course_id}?year=${term.year}&code=${term.code}`)}
          />
        ))}</div>
        {!loading && results.length > visibleCount && (
          <button className="btn btn-secondary search-more" onClick={() => setVisibleCount((count) => count + SECTION_BATCH_SIZE)}>
            Show {Math.min(SECTION_BATCH_SIZE, results.length - visibleCount)} more sections
          </button>
        )}
        {!loading && !error && !hasAnyFilter && results.length === 0 && (
          <EmptyState icon="search">
            No sections to show yet for {termLabel(term)}. Type a course name, subject, core code, or
            index number above — or tap a core code or choose a subject.
          </EmptyState>
        )}
        {!loading && !error && hasAnyFilter && results.length === 0 && (
          <EmptyState icon="search">No sections match yet — try a different search.</EmptyState>
        )}
      </section>
    </div>
  );
}
