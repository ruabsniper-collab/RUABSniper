import { BulkSnipes } from "../components/BulkSnipes";
import { useSectionWindow } from "../lib/useSectionWindow";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSeatRefresh } from "../lib/useSeatRefresh";
import { Link, useLocation, useParams } from "react-router-dom";
import { getCourseSections } from "../lib/courses";
import { addWatch, listWatches, removeWatch } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { SectionPlaceholders, SectionRow, creditsLabel } from "../components/SectionRow";
import { EmptyState } from "../components/EmptyState";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import type { SectionWithCourse, Watch } from "../types/db";
import { termLabel } from "../lib/term";
import { byProfessor } from "../lib/courseDetail";
import { GradeHistory } from "../components/GradeHistory";
import { gradeCourseCode } from "../lib/gradeHistory";
import { SeatHistory } from "../components/SeatHistory";
import { ArrowDownIcon, CheckIcon, ChevronLeftIcon } from "../components/icons";
import "./course.css";
import { usingSavedCatalog } from "../lib/catalogSnapshot";
import { PageHeader } from "../components/PageHeader";

function sectionLabel(section: SectionWithCourse): string {
  return `${section.courses.subject_code}:${section.courses.course_number} sec ${section.section_number}`;
}

function CourseNavigation({ count, fromSnipes }: { count: number; fromSnipes: boolean }) {
  const [inSections, setInSections] = useState(false);
  const { hash } = useLocation();
  useEffect(() => {
    const grades = document.getElementById("grade-history");
    const sections = document.getElementById("section-heading");
    if (!count || !grades || !sections) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      // Short courses can reach the bottom before the heading reaches the toolbar.
      const atEnd = window.scrollY > 0 && window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      setInSections(atEnd || sections.getBoundingClientRect().top <= 160);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const observer = new ResizeObserver(schedule);
    observer.observe(grades);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [count]);

  // Grade and instructor data arrive independently. Keep direct section links
  // aligned until the reader starts interacting with the page.
  useEffect(() => {
    const grades = document.getElementById("grade-history");
    if (!count || !grades || hash !== "#section-heading") return;
    const observer = new ResizeObserver(() => {
      document.getElementById("section-heading")?.scrollIntoView({ block: "start" });
    });
    observer.observe(grades);
    const stop = () => observer.disconnect();
    const events = ["wheel", "pointerdown", "keydown", "touchstart"];
    events.forEach(event => window.addEventListener(event, stop, { passive: true }));
    return () => {
      stop();
      events.forEach(event => window.removeEventListener(event, stop));
    };
  }, [count, hash]);

  function jump(id: string) {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  return <nav className="course-navigation" aria-label="Course navigation">
    <Link className="back-link" to={fromSnipes ? "/watches" : "/"}>
      <ChevronLeftIcon /> {fromSnipes ? "Snipes" : "Search"}
    </Link>
    {count > 0 && <div className="course-switch" data-sections={inSections}>
      <button type="button" aria-current={!inSections ? "location" : undefined}
        onClick={() => jump("grade-history")}>Grades</button>
      <button type="button" aria-current={inSections ? "location" : undefined}
        onClick={() => jump("section-heading")}>Sections <span>{count}</span></button>
    </div>}
  </nav>;
}

export function CourseDetailPage() {
  const { courseId = "" } = useParams();
  const { hash, search, state } = useLocation();
  const listing = new URLSearchParams(search).get("listing");
  const [sections, setSections] = useState<SectionWithCourse[]>([]);
  const { visibleCount, more, showMore, resetWindow } = useSectionWindow(sections.length);
  useEffect(() => { resetWindow(); }, [courseId, resetWindow]);
  const [highest, setHighest] = useState(false);
  const [watches, setWatches] = useState<Watch[] | null>(null);
  const [watchError, setWatchError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const sequence = useRef(0);
  const watchSequence = useRef(0);
  const refreshWatches = useCallback(async () => {
    const read = ++watchSequence.current;
    try {
      const next = await listWatches();
      if (read === watchSequence.current) { setWatches(next); setWatchError(false); }
    } catch {
      if (read === watchSequence.current) setWatchError(true);
    }
  }, []);
  const refresh = useCallback(async () => {
    const read = ++sequence.current;
    setLoading(true);
    setError(false);
    void refreshWatches();
    try {
      const data = await getCourseSections(courseId, rows => {
        if (read === sequence.current) setSections(previous => previous.length ? previous : rows);
      });
      if (read === sequence.current) setSections(data);
    } catch {
      if (read === sequence.current) setError(true);
    } finally {
      if (read === sequence.current) setLoading(false);
    }
  }, [courseId, refreshWatches]);

  useEffect(() => {
    void refresh();
    return () => { sequence.current++; watchSequence.current++; };
  }, [refresh]);
  useSeatRefresh(refresh);

  // Course data, never a link's query parameters, determines which semester is watched.
  const first = sections[0];
  const watchIdByIndex = new Map(watches?.filter(w =>
    w.term_year === first?.term_year && w.term_code === first?.term_code
  ).map(w => [w.index_number, w.id]));
  const semester = first ? termLabel({ year: first.term_year, code: first.term_code }) : "";

  const hasGradeHistory = sections.length > 0;
  useEffect(() => {
    if (hash === "#grade-history" && hasGradeHistory) document.getElementById("grade-history")?.scrollIntoView({ block: "start" });
    if (hash === "#section-heading" && hasGradeHistory) document.getElementById("section-heading")?.scrollIntoView({ block: "start" });
  }, [courseId, hash, listing, hasGradeHistory]);

  async function toggleWatch(section: SectionWithCourse) {
    const term = { year: section.term_year, code: section.term_code };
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
      const hadNoWatchesBefore = watches?.length === 0;
      await addWatch(term, section.index_number, section.open);
      haptic("confirm");
      showToast(`Sniping ${sectionLabel(section)}`, "success", undefined, "target");
      void maybePromptAfterAddingWatch(hadNoWatchesBefore).catch(() => showToast("Check notification permissions in Settings."));
    }
    await refreshWatches();
  }

  const multipleListings = new Set(sections.map((section) => section.courses.title)).size > 1;
  const gradeCodes = [...new Set(sections.map(section => gradeCourseCode(section.courses)))];

  // Put the tapped listing first so delayed grade files cannot shift the scroll target.
  if (listing) gradeCodes.sort((a, b) => Number(b === listing) - Number(a === listing));

  return (
    <div className="course-detail">
      <CourseNavigation count={sections.length} fromSnipes={!!state?.fromSnipes} />
      {error && <p className="error-text" role="alert">Couldn’t refresh sections. <button className="filter-reset" onClick={refresh}>Retry</button></p>}

      {loading && sections.length === 0 && (
        <SectionPlaceholders label="Loading sections" />
      )}

      {sections[0] && (
        <div className="course-overview">
          <PageHeader eyebrow={`${sections[0].courses.subject_code}:${sections[0].courses.course_number} · ${semester}`} title={multipleListings ? "Course sections" : sections[0].courses.title} />
          <div className="course-overview-facts">
          {!multipleListings && creditsLabel(sections[0].courses.credits) && (
            <span>{creditsLabel(sections[0].courses.credits)}</span>
          )}
          {!multipleListings && sections[0].courses.core_codes.length > 0 && (
            <span>Core: {sections[0].courses.core_codes.join(", ")}</span>
          )}
          </div>
        </div>
      )}
      {first && usingSavedCatalog({ year:first.term_year, code:first.term_code }) &&
        <p className="saved-catalog">Saved course details · Seats checked separately</p>}
      <div id="grade-history" tabIndex={-1}>{gradeCodes.map(code => <GradeHistory key={code ?? "unknown-listing"} courseCode={code}
        semester={semester} roster={sections.filter(s => gradeCourseCode(s.courses) === code).map(s => s.instructors)} />)}</div>
      {sections.length > 0 && <div id="section-heading" tabIndex={-1} className="content-heading section-heading">
        <h2>Sections <span>{sections.length}</span></h2>
        {sections.length > 1 && sections.some(s => s.professorRating?.avg_rating) &&
          <button type="button" aria-pressed={highest} onClick={() => setHighest(value => !value)}>
            {highest ? <CheckIcon /> : <ArrowDownIcon />} Highest rated
          </button>}
      </div>}
      {watchError && <p role="alert" className="error-text">Couldn’t load your snipes. <button className="filter-reset" onClick={refreshWatches}>Retry</button></p>}
      {first && watches && !watchError && <BulkSnipes sections={sections} existing={watchIdByIndex}
        term={{year:first.term_year,code:first.term_code}} firstWatch={!watches.length}
        disabled={error || loading || first.course_id !== courseId} refresh={refreshWatches} />}
      {first && <SeatHistory sections={sections} term={{ year:first.term_year, code:first.term_code }} />}
      <div className="section-list">{(highest ? [...sections].sort(byProfessor) : sections).slice(0, visibleCount).map((item) => (
        <SectionRow
          key={item.id}
          fromSnipes={!!state?.fromSnipes}
          section={item}
          isWatched={watches ? watchIdByIndex.has(item.index_number) : undefined}
          checkingSeats={loading}
          onToggleWatch={!watchError ? () => toggleWatch(item) : undefined}
        />
      ))}</div>
      {sections.length > visibleCount && <button ref={more} className="btn btn-secondary search-more" onClick={showMore}>
        Show {Math.min(40, sections.length - visibleCount)} more sections
      </button>}

      {!loading && !error && sections.length === 0 && (
        <EmptyState icon="search">No sections found for this course.</EmptyState>
      )}
    </div>
  );
}
