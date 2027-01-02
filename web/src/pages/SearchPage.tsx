import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSeatRefresh } from "../lib/useSeatRefresh";
import { useLocation } from "react-router-dom";
import { useSectionWindow } from "../lib/useSectionWindow";
import { browseSections, searchCourses } from "../lib/courses";
import { guessCurrentTerm, loadTermPreference, saveTermPreference, termKey, termLabel, termOptions, type Term } from "../lib/term";
import { addWatch, listWatches, removeWatch } from "../lib/watches";
import {
  getActiveScheduleId,
  listSchedules,
  setActiveScheduleId as persistActiveScheduleId,
  type ScheduleBlock,
  type ScheduleSet,
} from "../lib/schedule";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { parseTimeToMilitary } from "../lib/time";
import { SectionPlaceholders, SectionRow } from "../components/SectionRow";
import { NotificationPrompt } from "../components/NotificationPrompt";
import { EmptyState } from "../components/EmptyState";
import { PullToRefreshIndicator } from "../components/PullToRefreshIndicator";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { usePullToRefresh } from "../lib/usePullToRefresh";
import type { SectionWithCourse } from "../types/db";
import { CourseFilters, DEFAULT_COURSE_FILTERS, activeFilterCount, type CourseFilterValues } from "../components/CourseFilters";
import { buildCatalogOptions, getCatalogOptions, type CatalogOptions } from "../lib/catalogOptions";
import { cachedCatalogSnapshot, catalogRefreshDelay, warmCatalogSnapshot, onCatalogChange, usingSavedCatalog } from "../lib/catalogSnapshot";
import { loadGradeSummaries } from "../lib/gradeSummaries";
import { PageHeader } from "../components/PageHeader";
import { CloseIcon, SearchIcon, TargetIcon } from "../components/icons";
import "./search.css";

function sectionLabel(section: SectionWithCourse): string {
  return `${section.courses.subject_code}:${section.courses.course_number} sec ${section.section_number}`;
}

const TERM_OPTIONS = termOptions();
const SECTION_BATCH_SIZE = 40;
const SearchControls = memo(CourseFilters);

type RowOptions = {
  results: SectionWithCourse[]; visibleCount: number; watches: Map<string, string> | null;
  travelBuffer: number; checking: boolean; toggleWatch?: (section: SectionWithCourse) => Promise<void>;
};

// Extending the list should only mount the new cards and grade badges.
const SearchCard = memo(function SearchCard({ item, watched, checking, travelBuffer, toggleWatch }:
  Pick<RowOptions, "checking" | "travelBuffer" | "toggleWatch"> & { item: SectionWithCourse; watched?: boolean }) {
  return <SectionRow section={item} isWatched={watched}
    travelBuffer={travelBuffer} checkingSeats={checking} onToggleWatch={toggleWatch ? () => toggleWatch(item) : undefined}
    courseHref={`/course/${item.course_id}?year=${item.term_year}&code=${item.term_code}`} />;
});

const SearchRows = memo(function SearchRows({ results, visibleCount, watches, ...options }: RowOptions) {
  return <div className="section-list">{results.slice(0, visibleCount).map(item => (
    <SearchCard key={item.id} item={item} watched={watches?.has(item.index_number)} {...options} />
  ))}</div>;
});

export function SearchPage() {
  const { pathname } = useLocation();
  const activeTab = pathname === "/";
  const input = useRef<HTMLInputElement>(null);
  const resultsRegion = useRef<HTMLElement>(null);
  // A real, user-controlled term instead of a single hardcoded guess --
  // see lib/term.ts's termOptions() comment for why: the old version
  // locked the whole app to whatever guessCurrentTerm() returned, with no
  // way to search or snipe any other term, which meant Spring was entirely
  // unreachable during exactly the Nov-Dec window its own registration
  // rush happens in. Falls back to the last term explicitly picked here
  // (if it's still current) before guessing fresh.
  const [term, setTerm] = useState<Term>(() => loadTermPreference() ?? guessCurrentTerm());
  const [rawQuery, setQuery] = useState("");
  const query = rawQuery.trim();
  const [filters, setFilters] = useState<CourseFilterValues>(DEFAULT_COURSE_FILTERS);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const searchCatalog = useRef<ReturnType<typeof cachedCatalogSnapshot>>(null);
  useEffect(() => {
    if (!activeTab) return;
    let active = true;
    // Start the shared GPA request before cards mount, not after the search.
    void loadGradeSummaries().catch(() => {});
    let timer: ReturnType<typeof setTimeout>;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (active && document.visibilityState === "visible") {
        timer = setTimeout(() => warm(true), delay);
      }
    };
    let observed = cachedCatalogSnapshot(term);
    const changed = () => {
      const next = cachedCatalogSnapshot(term);
      if (!active || !next || next === observed) return;
      observed = next;
      setCatalogOptions(buildCatalogOptions(next));
      setOptionsError(false);
      setOptionsLoading(false);
      // A disk restore can finish well before the network refresh.
      setTimeout(() => {
        if (active && next === observed && next !== searchCatalog.current) setCatalogVersion(value => value + 1);
      }, 0);
    };
    const unsubscribe = onCatalogChange(term, changed);
    const warm = (force = false) => {
      if (!active || document.visibilityState !== "visible") return;

      void warmCatalogSnapshot(term, force).then(() => {
        const next = cachedCatalogSnapshot(term);
        if (!active) return;
        schedule(next ? catalogRefreshDelay(term) : 60_000);
        changed();
      }).catch(() => {
        if (active && !cachedCatalogSnapshot(term) && searchCatalog.current) setCatalogVersion(value => value + 1);
        schedule(60_000);
      });
    };
    warm();
    const onVisible = () => { if (document.visibilityState === "visible") warm(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; unsubscribe(); clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [term, activeTab]);
  const { availability, subjectCode, coreCodes, minRating, minRatingCount, creditsFilter, includeUnrated, requireRmpMatch,
    sortByRating, minGpa, minGradeCount, sortByGpa, locations, filterDays, earliestStartText, latestEndText, hideConflicts, travelBuffer } = filters;
  const [catalogOptions, setCatalogOptions] = useState<CatalogOptions>({ subjects: [], cores: [] });
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState(false);
  const [optionsAttempt, setOptionsAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setOptionsLoading(true); setOptionsError(false);
    setCatalogOptions({ subjects: [], cores: [] });
    getCatalogOptions(term, request.signal).then(options => {
      if (!request.signal.aborted) setCatalogOptions(options);
    }).catch(() => { if (!request.signal.aborted) { setOptionsError(true); setCatalogOptions({ subjects: [], cores: [] }); } })
      .finally(() => { if (!request.signal.aborted) setOptionsLoading(false); });
    return () => request.abort();
  }, [term, optionsAttempt]);
  const [schedules, setSchedules] = useState<ScheduleSet[]>([]);
  const [activeScheduleId, setActiveScheduleId] = useState("");
  const [mySchedule, setMySchedule] = useState<ScheduleBlock[]>([]);
  const [scheduleError, setScheduleError] = useState(false);
  const [scheduleName, setScheduleName] = useState("");
  const [results, setResults] = useState<SectionWithCourse[]>([]);
  const openCount = useMemo(() => {
    let count = 0;
    for (const row of results) {
      if (row.open == null) return null;
      if (row.open) count++;
    }
    return count;
  }, [results]);
  const [partial, setPartial] = useState(false);
  const { visibleCount, more, showMore, resetWindow } = useSectionWindow(results.length, activeTab);
  const [watchIdByIndex, setWatchIdByIndex] = useState<Map<string, string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [snipesError, setSnipesError] = useState(false);
  const retryOptions = useCallback(() => setOptionsAttempt(attempt => attempt + 1), []);
  const updateFilters = useCallback((patch: Partial<CourseFilterValues>) => {
    setFilters(previous => Object.keys(patch).some(key => previous[key as keyof CourseFilterValues] !== patch[key as keyof CourseFilterValues])
      ? { ...previous, ...patch } : previous);
  }, []);

  const filterCount = activeFilterCount(filters);
  const hasAnyFilter = query !== "" || filterCount > 0;
  const hasSearchConstraints = sortByGpa || query !== "" || filterCount > Number(availability !== "all");
  const conflicts = hideConflicts ? mySchedule : undefined;
  const lastQuery = useRef({ filters, query, term, conflicts });
  const resultsCurrent = lastQuery.current.query === query && lastQuery.current.filters === filters &&
    lastQuery.current.term === term && lastQuery.current.conflicts === conflicts;

  const latestWatchRead = useRef(0);
  const watchTotal = useRef(0);
  const visibleTerm = useRef(term);
  const refreshWatches = useCallback(async () => {
    if (visibleTerm.current !== term) return;
    const read = ++latestWatchRead.current;
    const watches = await listWatches().catch(() => null);
    if (read !== latestWatchRead.current) return;
    setSnipesError(!watches);
    if (!watches) return;
    watchTotal.current = watches.length;
    const relevant = watches.filter((w) => w.term_year === term.year && w.term_code === term.code);
    setWatchIdByIndex(previous => previous?.size === relevant.length && relevant.every(w => previous.get(w.index_number) === w.id)
      ? previous : new Map(relevant.map((w) => [w.index_number, w.id])));
  }, [term]);

  const refreshSchedules = useCallback(() => {
    try {
      const sets = listSchedules();
      const id = getActiveScheduleId(sets);
      const active = sets.find(s => s.id === id) ?? sets[0];
      setSchedules(sets);
      setActiveScheduleId(active.id);
      setMySchedule(active.blocks);
      setScheduleName(active.name);
      setScheduleError(false);
    } catch {
      setSchedules([]);
      setMySchedule([]);
      setActiveScheduleId("");
      setScheduleName("");
      setScheduleError(true);
      updateFilters({ hideConflicts: false });
    }
  }, [updateFilters]);

  // Refresh on return and when another tab edits the active schedule.
  useEffect(() => {
    if (!activeTab) return;
    refreshSchedules();
    const changed = (event: StorageEvent) => {
      if (!event.key || event.key === "ruabsniper:scheduleSets" || event.key === "ruabsniper:activeScheduleId") refreshSchedules();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [activeTab, refreshSchedules]);

  useEffect(() => {
    if (activeTab) void refreshWatches();
  }, [activeTab, refreshWatches]);

  const handleScheduleChange = useCallback((id: string) => {
    try {
      persistActiveScheduleId(id);
      refreshSchedules();
      haptic("tap");
    } catch { showToast("Couldn’t switch schedules. Check browser storage."); }
  }, [refreshSchedules]);

  const searchRequest = useRef<AbortController | null>(null);
  const scheduled = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runSearch = useCallback(async (reuseRecentSeats = false) => {
    if (scheduled.current !== null) clearTimeout(scheduled.current);
    scheduled.current = null;
    searchRequest.current?.abort();
    const request = new AbortController();
    searchRequest.current = request;
    setLoading(true);
    setError(null);
    // A changed status filter cannot preview stale rows from the other side.
    // Ordinary background refreshes preserve the last verified WebReg links.
    const changed = () => lastQuery.current.query !== query || lastQuery.current.filters !== filters ||
      lastQuery.current.conflicts !== conflicts || lastQuery.current.term !== term;
    if (availability !== "all" && changed()) {
      setResults([]);
    }
    // Avoid flashing placeholders on quick edits, but don't leave unrelated
    // courses under the new search heading during a slow first lookup.
    const delayed = changed() ? setTimeout(() => {
      if (!request.signal.aborted && changed()) setResults([]);
    }, 250) : undefined;
    searchCatalog.current = cachedCatalogSnapshot(term);
    try {
      const preview = (sections: SectionWithCourse[], incomplete = false) => {
        if (request.signal.aborted) return;
        setPartial(incomplete);
        lastQuery.current = { query, filters, term, conflicts };
        setResults(previous => {
          // A background refresh of the same rows should not hide an active
          // WebReg button. Existing seat timestamps still expire normally.
          const sameRows = previous.length === sections.length && previous.every((section, i) => section.id === sections[i].id);
          return sameRows ? previous : sections;
        });
      };
      const usedSnapshot = () => {
        if (!request.signal.aborted) searchCatalog.current = cachedCatalogSnapshot(term);
      };
      const data = !hasSearchConstraints
        ? await browseSections(term, request.signal, sortByRating, availability, preview, usedSnapshot, { reuseRecentSeats })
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
            mySchedule: conflicts,
            travelBufferMinutes: travelBuffer,
            days: filterDays.length ? filterDays : undefined,
            // Empty native time controls leave the corresponding bound open.
            earliestStart: parseTimeToMilitary(earliestStartText) ?? undefined,
            latestEnd: parseTimeToMilitary(latestEndText) ?? undefined,
          }, request.signal, preview, usedSnapshot, { reuseRecentSeats });
      if (!request.signal.aborted) {
        lastQuery.current = { query, filters, term, conflicts };
        setResults(data);
        setPartial(false);
      }
    } catch (e) {
      if (!request.signal.aborted) {
        if (changed()) setResults([]);
        setError(e instanceof Error ? e.message : "Search failed");
      }
    } finally {
      clearTimeout(delayed);
      if (!request.signal.aborted) setLoading(false);
    }
  }, [hasSearchConstraints, term, query, filters, conflicts]);

  useEffect(() => {
    resetWindow();
  }, [query, term, filters, resetWindow]);

  const priorQuery = useRef("");
  useEffect(() => {
    if (!activeTab) return;
    const typing = query && query !== priorQuery.current;
    priorQuery.current = query;
    // Only debounce keystrokes. A filter tap, term change or newly available
    // local catalog can run right away, even when there is text in the box.
    scheduled.current = setTimeout(() => void runSearch(true), typing ? cachedCatalogSnapshot(term) ? 12 : 100 : 0);
    return () => {
      if (scheduled.current !== null) clearTimeout(scheduled.current);
      scheduled.current = null;
      searchRequest.current?.abort();
    };
  }, [activeTab, query, filters, conflicts, term, runSearch, catalogVersion]);
  const refreshSearch = useCallback(() => runSearch(), [runSearch]);
  useSeatRefresh(refreshSearch, activeTab);

  const { pull, refreshing, threshold } = usePullToRefresh(
    () => Promise.all([runSearch(), refreshWatches()]).then(() => {}),
    activeTab,
  );
  const showResults = useCallback(() => {
    requestAnimationFrame(() => {
      resultsRegion.current?.focus({ preventScroll: true });
      resultsRegion.current?.scrollIntoView({ block: "start" });
    });
  }, []);

  function handleTermChange(key: string) {
    const next = TERM_OPTIONS.find((t) => termKey(t) === key);
    if (!next) return;
    setResults([]);
    setLoading(true);
    visibleTerm.current = next;
    latestWatchRead.current++;
    setWatchIdByIndex(null);
    setTerm(next);
    updateFilters({ subjectCode: "", coreCodes: [] });
    saveTermPreference(next);
  }

  const toggleWatch = useCallback(async (section: SectionWithCourse) => {
    if (!watchIdByIndex) return;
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
      const hadNoWatchesBefore = watchTotal.current === 0;
      await addWatch(term, section.index_number, section.open);
      haptic("confirm");
      showToast(`Sniping ${sectionLabel(section)}`, "success", undefined, "target");
      void maybePromptAfterAddingWatch(hadNoWatchesBefore).catch(() => showToast("Check notification permissions in Settings."));
    }
    await refreshWatches();
  }, [term, watchIdByIndex, refreshWatches]);

  return (
    <div className="course-search">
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
      <form role="search" className="search-field discovery-search" onSubmit={event => {
        event.preventDefault();
        if (scheduled.current !== null) void runSearch(true);
        showResults();
      }}>
        <span className="discovery-search-icon" aria-hidden="true"><SearchIcon /></span>
        <input ref={input} className="input search-input" aria-label="Search courses" placeholder="Course, professor, or index"
          inputMode="search" enterKeyHint="search" autoComplete="off" autoCapitalize="off" spellCheck={false}
          value={rawQuery} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === "Escape") setQuery(""); }} />
        {rawQuery && <button type="button" className="search-clear" aria-label="Clear search" onClick={() => { setQuery(""); input.current?.focus(); }}><CloseIcon /></button>}
      </form>
      <SearchControls value={filters} onChange={updateFilters} onDone={showResults}
        resultCount={hasSearchConstraints && resultsCurrent && !loading && !partial && !error ? results.length : undefined}
        options={catalogOptions} optionsLoading={optionsLoading} optionsError={optionsError} onRetryOptions={retryOptions}
        schedules={schedules} activeScheduleId={activeScheduleId} onScheduleChange={handleScheduleChange}
        scheduleName={scheduleName} scheduleBlocks={mySchedule.length} />

      {usingSavedCatalog(term) && <p className="saved-catalog" role="status">Saved course details · Seats checked separately</p>}
      {scheduleError && <p role="alert" className="error-text">Schedule unavailable. Conflicts aren’t filtered. <button className="filter-reset" onClick={refreshSchedules}>Retry</button></p>}
      {snipesError && <p role="alert" className="error-text">Couldn't refresh your snipes. <button className="filter-reset" onClick={refreshWatches}>Retry</button></p>}
      <section ref={resultsRegion} className="search-results" tabIndex={-1} aria-label="Course results" aria-busy={loading}>
        {loading && results.length > 0 && <div className="search-progress" role="status" aria-label="Searching" />}
        {error && <p role="alert" className="error-text">{error} <button className="filter-reset" onClick={refreshSearch}>Retry search</button></p>}
        {(results.length > 0 || loading) && (
          <div className="search-results-header">
            <h2>{hasSearchConstraints ? "Search results" : availability === "open" ? "Open sections" : availability === "closed" ? "Closed sections" : "Browse sections"}</h2>
            <span className="pill search-result-count" role="status" aria-atomic="true">
              {!results.length ? "Searching…" : <>
                {(!hasSearchConstraints || partial) && "Preview · "}
                {results.length.toLocaleString("en-US")} {results.length === 1 ? "section" : "sections"}
                {resultsCurrent && hasSearchConstraints && !partial && availability === "all" && openCount !== null &&
                  <span className="result-availability" data-open={openCount > 0}>{openCount.toLocaleString("en-US")} open</span>}
              </>}
            </span>
          </div>
        )}
        {loading && !results.length && <SectionPlaceholders label="Loading courses" />}
        <SearchRows travelBuffer={travelBuffer} results={results} visibleCount={visibleCount} watches={watchIdByIndex} checking={loading && results[0]?.open === null} toggleWatch={snipesError ? undefined : toggleWatch} />
        {results.length > visibleCount && (
          <button ref={more} className="btn btn-secondary search-more" onClick={showMore}>
            Show {Math.min(SECTION_BATCH_SIZE, results.length - visibleCount)} more sections
          </button>
        )}
        {!loading && !error && !hasAnyFilter && results.length === 0 && (
          <EmptyState icon="search">
            No sections listed yet for {termLabel(term)}. Try a different semester.
          </EmptyState>
        )}
        {!loading && !error && hasAnyFilter && results.length === 0 && (
          <EmptyState icon="search" action={<div className="search-recovery">
            {availability !== "all" &&
              <button className="btn btn-secondary" onClick={() => updateFilters({ availability: "all" })}>
                Include {availability === "open" ? "closed" : "open"} sections
              </button>}
            {filterCount > Number(availability !== "all") &&
              <button className="btn btn-secondary" onClick={() => updateFilters({ ...DEFAULT_COURSE_FILTERS, sortByGpa, sortByRating })}>
                Clear filters
              </button>}
            {query && <button className="filter-reset" onClick={() => {
              input.current?.focus();
              input.current?.select();
              input.current?.scrollIntoView({ block: "center" });
            }}>Edit search</button>}
          </div>}>
            <strong>{availability === "all" ? "No matching sections" : `No matching ${availability} sections`}</strong>
            {query ? <span className="empty-query">“{query}” · </span> : null}{termLabel(term)}
          </EmptyState>
        )}
      </section>
    </div>
  );
}
