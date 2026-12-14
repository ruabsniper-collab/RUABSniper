import { useCallback, useEffect, useRef, useState } from "react";
import { useSeatRefresh } from "../lib/useSeatRefresh";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";
import { getCourseSections } from "../lib/courses";
import { addWatch, listWatches, removeWatch } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { SectionRow, creditsLabel } from "../components/SectionRow";
import { EmptyState } from "../components/EmptyState";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import type { SectionWithCourse } from "../types/db";
import { termLabel, type Term } from "../lib/term";
import { byProfessor } from "../lib/courseDetail";
import { GradeHistory } from "../components/GradeHistory";
import { gradeCourseCode } from "../lib/gradeHistory";
import { PageHeader } from "../components/PageHeader";

function sectionLabel(section: SectionWithCourse): string {
  return `${section.courses.subject_code}:${section.courses.course_number} sec ${section.section_number}`;
}

export function CourseDetailPage() {
  const { courseId = "" } = useParams();
  const { hash } = useLocation();
  const [searchParams] = useSearchParams();
  const term: Term = { year: Number(searchParams.get("year")), code: Number(searchParams.get("code")) };

  const [sections, setSections] = useState<SectionWithCourse[]>([]);
  const [highest, setHighest] = useState(false);
  const [watchIdByIndex, setWatchIdByIndex] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const sequence = useRef(0);
  const watchTotal = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++sequence.current;
    setLoading(true);
    setError(null);
    try {
      const [data, watches] = await Promise.all([getCourseSections(courseId), listWatches()]);
      if (read !== sequence.current) return;
      watchTotal.current = watches.length;
      setSections(data);
      setWatchIdByIndex(
        new Map(
          watches
            .filter((w) => w.term_year === term.year && w.term_code === term.code)
            .map((w) => [w.index_number, w.id]),
        ),
      );
    } catch (e) {
      if (read !== sequence.current) return;
      setError(e instanceof Error ? e.message : "Couldn't load this course");
    } finally {
      if (read === sequence.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, term.year, term.code]);

  useEffect(() => {
    setSections([]);
    setHighest(false);
    refresh();
    return () => { sequence.current++; };
  }, [refresh]);
  useSeatRefresh(refresh);

  const hasGradeHistory = sections.length > 0;
  useEffect(() => {
    if (hash === "#grade-history" && hasGradeHistory) document.getElementById("grade-history")?.scrollIntoView({ block: "start" });
  }, [courseId, hash, hasGradeHistory]);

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
          await refresh();
        },
      });
    } else {
      const hadNoWatchesBefore = watchTotal.current === 0;
      await addWatch(term, section.index_number, section.open);
      haptic("confirm");
      showToast(`🎯 Sniping ${sectionLabel(section)}`, "success");
      void maybePromptAfterAddingWatch(hadNoWatchesBefore).catch(() => showToast("Check notification permissions in Settings."));
    }
    await refresh();
  }

  const multipleListings = new Set(sections.map((section) => section.courses.title)).size > 1;
  const gradeCodes = [...new Set(sections.map(section => gradeCourseCode(section.courses)))];

  return (
    <div>
      <Link className="back-link" to="/">← All courses</Link>
      {error && <p className="error-text">{error}</p>}

      {loading && sections.length === 0 && (
        <div>
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      )}

      {sections[0] && (
        <div className="course-overview">
          <PageHeader eyebrow={`${sections[0].courses.subject_code}:${sections[0].courses.course_number}`} title={multipleListings ? "Course sections" : sections[0].courses.title} />
          <div className="course-overview-facts">
          {!multipleListings && creditsLabel(sections[0].courses.credits) && (
            <span>{creditsLabel(sections[0].courses.credits)}</span>
          )}
          {sections[0].courses.core_codes.length > 0 && (
            <span>Core: {sections[0].courses.core_codes.join(", ")}</span>
          )}
          </div>
        </div>
      )}
      <div id="grade-history">{gradeCodes.map(code => <GradeHistory key={code ?? "unknown-listing"} courseCode={code}
        semester={termLabel(term)} roster={sections.filter(s => gradeCourseCode(s.courses) === code).map(s => s.instructors)} />)}</div>
      {sections.length > 0 && <div className="content-heading section-heading">
        <h2>Sections <span>{sections.length}</span></h2>
        {sections.length > 1 && sections.some(s => s.professorRating?.avg_rating) &&
          <button type="button" aria-pressed={highest} onClick={() => setHighest(value => !value)}>
            <span aria-hidden="true">{highest ? "✓" : "↓"}</span> Highest rated
          </button>}
      </div>}
      <div className="section-list">{(highest ? [...sections].sort(byProfessor) : sections).map((item) => (
        <SectionRow
          key={item.id}
          section={item}
          isWatched={watchIdByIndex.has(item.index_number)}
          onToggleWatch={() => toggleWatch(item)}
        />
      ))}</div>

      {!loading && !error && sections.length === 0 && (
        <EmptyState icon="search">No sections found for this course.</EmptyState>
      )}
    </div>
  );
}
