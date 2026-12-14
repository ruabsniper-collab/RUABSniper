import { useEffect, useState } from "react";
import { GRADE_SOURCE, getGradeHistory, gpaTone, gradeRecordKey, gradeRecordLabel, summarizeGrades, type GradeHistory as History } from "../lib/gradeHistory";

const countLabel = (count: number) => count.toLocaleString("en-US");

export function GradeHistory({ courseCode }: { courseCode: string | null }) {
  const [history, setHistory] = useState<History | null>(null);
  const [loading, setLoading] = useState(Boolean(courseCode));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState("all");
  useEffect(() => {
    const request = new AbortController();
    setHistory(null); setFailed(false); setSelection("all"); setLoading(Boolean(courseCode));
    if (courseCode) void getGradeHistory(courseCode, request.signal).then(data => {
      if (!request.signal.aborted) setHistory(data);
    }).catch(() => { if (!request.signal.aborted) setFailed(true); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [courseCode, attempt]);
  const selectedTerms = history?.terms.filter(term => selection === "all" || gradeRecordKey(term) === selection) ?? [];
  const includesCombinedHistory = history?.terms.some(term => term.period) ?? false;
  const summary = summarizeGrades(selectedTerms);
  const comparable = history?.terms.filter(term => !term.period)
    .sort((a,b) => b.year - a.year || b.code - a.code)
    .map(term => ({ term, ...summarizeGrades([term]) })).filter(row => row.gpa != null) ?? [];
  const outsideRelease = Boolean(courseCode && !GRADE_SOURCE.units.includes(courseCode.slice(0, 2)));
  return <section className="grade-history" aria-label={`Grade history${courseCode ? ` for ${courseCode}` : ""}`} aria-busy={loading}>
    <div className="grade-history-heading"><div><h2>Grade history</h2><p>{courseCode ? `${courseCode} · ` : ""}All instructors</p></div>
      {history && <span className="grade-history-badge">{selectedTerms.length === 1 ? gradeRecordLabel(selectedTerms[0]) : includesCombinedHistory ? "All available history" : `${selectedTerms.length} semesters`}</span>}
    </div>
    {loading ? <p className="hint" role="status">Loading past grades…</p> : failed ? <p className="hint" role="status">Couldn't load past grades. <button className="filter-reset" onClick={() => setAttempt(value => value + 1)}>Try again</button></p> : !history ?
      <div><p className="hint">{outsideRelease ? `School ${courseCode!.slice(0, 2)} isn't included in the grade releases used here.` : "The released records don't include grades for this exact course listing."} {GRADE_SOURCE.coverageNote} Missing records do not mean a zero GPA.</p>
      </div> : <>
      <label className="grade-term-picker"><span>{includesCombinedHistory ? "Period" : "Semester"}</span><select className="input" aria-label={`Grade history period for ${courseCode}`} value={selection} onChange={e => setSelection(e.target.value)}>
        <option value="all">{includesCombinedHistory ? "All available history" : "All available semesters"}</option>{history.terms.map(term => <option key={gradeRecordKey(term)} value={gradeRecordKey(term)}>{gradeRecordLabel(term)}</option>)}
      </select></label>
      <div className="grade-summary">
        <div className={`grade-summary-gpa ${summary.gpa === null ? "" : `gpa-${gpaTone(summary.gpa)}`}`}><span>Average GPA</span><strong>{summary.gpa === null ? "—" : summary.gpa.toFixed(2)}</strong><span>out of 4.00</span></div>
        <div><strong>{summary.aRate === null ? "—" : `${(summary.aRate * 100).toFixed(1)}%`}</strong><span>Earned an A</span></div>
        <div><strong>{countLabel(summary.letterGrades)}</strong><span>Letter grades</span></div>
      </div>
      {summary.letterGrades > 0 && summary.letterGrades < 20 && <p className="grade-caution">Small sample · Only {summary.letterGrades} letter {summary.letterGrades === 1 ? "grade" : "grades"} reported.</p>}
      {summary.letterGrades > 0 ? <div className="grade-distribution" role="list" aria-label="Letter grade distribution">
        {summary.distribution.map(({ grade, count, percent }) => <div className={`grade-distribution-row ${grade === "A" || grade === "B+" || grade === "B" ? "gpa-high" : grade === "C+" || grade === "C" ? "gpa-mid" : "gpa-low"}`} role="listitem" key={grade} aria-label={`${grade}: ${(percent * 100).toFixed(1)}%, ${countLabel(count)} grades`}>
          <span className="grade-letter">{grade}</span><span className="grade-track" aria-hidden="true"><span style={{ width: `${percent * 100}%` }} /></span><span className="grade-count">{countLabel(count)}</span><span className="grade-percent">{(percent * 100).toFixed(1)}%</span>
        </div>)}
      </div> : <p className="hint">No letter grades were reported for this selection.</p>}
      {comparable.length >= 2 && <details className="grade-compare">
        <summary>Compare semesters</summary>
        {comparable.map(({ term, gpa, letterGrades }) =>
          <button key={gradeRecordKey(term)} aria-pressed={selection === gradeRecordKey(term)}
            onClick={() => setSelection(selection === gradeRecordKey(term) ? "all" : gradeRecordKey(term))}>
            <span>{gradeRecordLabel(term)}</span>
            <span>{countLabel(letterGrades)} {letterGrades === 1 ? "grade" : "grades"}</span>
            <strong className={`gpa-${gpaTone(gpa!)}`}>{gpa!.toFixed(2)}</strong>
          </button>)}
      </details>}
    </>}
  </section>;
}
