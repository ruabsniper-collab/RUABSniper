import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { SectionWithCourse } from "../types/db";
import { gradeCourseCode } from "../lib/gradeHistory";
import { cachedGradeSummary, loadGradeSummaries, type GradeSummary } from "../lib/gradeSummaries";

const gradeCountFormat = Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function GradeBadge({ section }: { section: SectionWithCourse }) {
  const course = section.courses;
  const code = gradeCourseCode(course);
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
  if (summary === undefined) return <span className="gpa-badge gpa-missing">GPA …</span>;
  if (summary?.[0] == null || summary[1] === 0) return <span className="gpa-badge gpa-missing" title="No released letter-grade history for this exact course listing">GPA —</span>;
  const count = summary[1].toLocaleString("en-US");
  const compact = gradeCountFormat.format(summary[1]);
  const tone = summary[0] >= 3 ? "high" : summary[0] >= 2 ? "mid" : "low";
  return <Link className={`gpa-badge gpa-${tone}`} to={`/course/${section.course_id}?year=${section.term_year}&code=${section.term_code}#grade-history`}
    onClick={e => e.stopPropagation()} title={`Historical course GPA ${summary[0].toFixed(2)} / 4 across ${count} letter grades, all instructors`}
    aria-label={`Historical course GPA ${summary[0].toFixed(2)} out of 4, ${count} letter grades. View grade history.`}>
    <strong>GPA {summary[0].toFixed(2)}</strong><span>{compact} grades</span>
  </Link>;
}
