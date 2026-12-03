import { useEffect, useState } from "react";
import { GRADE_SOURCE, getGradeHistory, gradeSourcesFor, summarizeGrades, type GradeHistory as History } from "../lib/gradeHistory";
import { termKey, termLabel } from "../lib/term";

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
  const selectedTerms = history?.terms.filter(term => selection === "all" || termKey(term) === selection) ?? [];
  const summary = summarizeGrades(selectedTerms);
  const outsideRelease = Boolean(courseCode && !GRADE_SOURCE.units.includes(courseCode.slice(0, 2)));
  const otherGradesUrl = courseCode ? `https://myclassgrades.com/school/rutgers/subject/${encodeURIComponent(courseCode.slice(0, 6))}` : "https://myclassgrades.com/school/rutgers";
  const sources = selectedTerms.length ? gradeSourcesFor(selectedTerms) : GRADE_SOURCE.sources;
  return <section className="grade-history" aria-label={`Grade history${courseCode ? ` for ${courseCode}` : ""}`} aria-busy={loading}>
    <div className="grade-history-heading"><div><h2>Grade history</h2><p>{courseCode ? `${courseCode} · ` : ""}All instructors</p></div><span className="grade-history-badge">Official records</span></div>
    {loading ? <p className="hint" role="status">Loading past grades…</p> : failed ? <p className="hint" role="status">Couldn't load past grades. <button className="filter-reset" onClick={() => setAttempt(value => value + 1)}>Try again</button></p> : !history ?
      <div><p className="hint">{outsideRelease ? `School ${courseCode!.slice(0, 2)} isn't included in the grade releases used here.` : "The released records don't include grades for this exact course listing."} {GRADE_SOURCE.coverageNote} Missing records do not mean a zero GPA.</p>
        <a className="grade-source" href={otherGradesUrl} target="_blank" rel="noopener noreferrer">Check this subject on My Class Grades ↗</a>
      </div> : <>
      <label className="grade-term-picker"><span>Semester</span><select className="input" aria-label={`Grade history semester for ${courseCode}`} value={selection} onChange={e => setSelection(e.target.value)}>
        <option value="all">All available semesters</option>{history.terms.map(term => <option key={termKey(term)} value={termKey(term)}>{termLabel(term)}</option>)}
      </select></label>
      <div className="grade-summary">
        <div><strong>{summary.gpa === null ? "—" : summary.gpa.toFixed(2)}</strong><span>Average GPA</span></div>
        <div><strong>{summary.aRate === null ? "—" : `${(summary.aRate * 100).toFixed(1)}%`}</strong><span>Earned an A</span></div>
        <div><strong>{countLabel(summary.letterGrades)}</strong><span>Letter grades</span></div>
      </div>
      {summary.letterGrades > 0 ? <div className="grade-distribution" role="list" aria-label="Letter grade distribution">
        {summary.distribution.map(({ grade, count, percent }) => <div className="grade-distribution-row" role="listitem" key={grade} aria-label={`${grade}: ${(percent * 100).toFixed(1)}%, ${countLabel(count)} grades`}>
          <span className="grade-letter">{grade}</span><span className="grade-track" aria-hidden="true"><span style={{ width: `${percent * 100}%` }} /></span><span className="grade-percent">{(percent * 100).toFixed(1)}%</span>
        </div>)}
      </div> : <p className="hint">No letter grades were reported for this selection.</p>}
      <p className="grade-history-note">{countLabel(summary.reportedGrades)} reported grades · {selectedTerms.length} {selectedTerms.length === 1 ? "semester" : "semesters"}.
        {summary.otherGrades > 0 && ` ${countLabel(summary.otherGrades)} other marks excluded from GPA and percentages${summary.withdrawals ? `, including ${countLabel(summary.withdrawals)} withdrawals` : ""}.`}</p>
      <details className="grade-method"><summary>How these numbers are calculated</summary><p>Weighted average of released letter-grade counts: A = 4, B+ = 3.5, B = 3, C+ = 2.5, C = 2, D = 1, F/XF = 0. Other marks, including withdrawals and pass/no-credit, are excluded from GPA and chart percentages. The F bar includes XF. Historical course totals combine all instructors and sections; they aren't a prediction for this professor.</p></details>
    </>}
    {sources.map(source => <a key={source.id} className="grade-source" href={source.source} target="_blank" rel="noopener noreferrer">Source: {source.label} ↗</a>)}
  </section>;
}
