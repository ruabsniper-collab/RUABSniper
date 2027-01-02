import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { SectionWithCourse } from "../types/db";
import { GRADE_SOURCE, gradeCourseCode, gpaTone } from "../lib/gradeHistory";
import { cachedGradeSummary, loadGradeSummaries, type GradeSummary } from "../lib/gradeSummaries";

const gradeCountFormat = Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function GradeBadge({ section, fromSnipes = false }: { section: SectionWithCourse; fromSnipes?: boolean }) {
  const course = section.courses;
  const code = gradeCourseCode(course);
  const gradeLink = `/course/${section.course_id}?year=${section.term_year}&code=${section.term_code}&listing=${encodeURIComponent(code ?? "")}#grade-history`;
  const [summary, setSummary] = useState<GradeSummary | null | undefined>(() => cachedGradeSummary(course));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setSummary(cachedGradeSummary(course)); setFailed(false);
    if (code) void loadGradeSummaries().then(data => { if (!cancelled) setSummary(data[code] ?? null); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [code]);
  if (failed) return <span className="gpa-badge gpa-missing">GPA unavailable</span>;
  if (summary === undefined) return <span className="gpa-badge gpa-loading" aria-busy="true">
    <span className="section-score-label">Average GPA</span>
    <span className="section-score" aria-hidden="true" />
    <span>Loading grades…</span>
  </span>;
  if (summary?.[0] == null || summary[1] === 0) return <Link className="gpa-badge gpa-missing"
    to={gradeLink} state={{ fromSnipes }} onClick={e => e.stopPropagation()}
    title={summary ? "This course's released records contain no GPA-bearing letter grades" : code && !GRADE_SOURCE.units.includes(code.slice(0, 2)) ? "This course's school is outside the grade releases used here. Tap for other grade records." : "No released grade records for this exact course. Tap for coverage details."}>
    {summary ? "No letter grades" : "No GPA data"}
  </Link>;
  const count = summary[1].toLocaleString("en-US");
  const compact = gradeCountFormat.format(summary[1]);
  const tone = gpaTone(summary[0]);
  return <Link className={`gpa-badge gpa-${tone}`} to={gradeLink} state={{ fromSnipes }}
    onClick={e => e.stopPropagation()} title={`Historical course GPA ${summary[0].toFixed(2)} / 4 across ${count} letter grades, all instructors`}
    aria-label={`Historical course GPA ${summary[0].toFixed(2)} out of 4, ${count} letter grades. View grade history.`}>
    <span className="section-score-label">Average GPA</span>
    <strong className="section-score">{summary[0].toFixed(2)}</strong>
    <span>{compact} {summary[1] === 1 ? "grade" : "grades"}</span>
    {summary[1] < 20 && <span className="grade-sample-note">Small sample</span>}
  </Link>;
}
