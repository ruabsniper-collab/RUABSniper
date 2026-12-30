import { gradeName } from "../lib/gradeName";
import { useEffect, useId, useState } from "react";
import { gradeRoster } from "../lib/courseDetail";
import { loadInstructors, type InstructorHistory } from "../lib/instructorHistory";
import { GRADE_SOURCE, getGradeHistory, gpaTone, gradeRecordKey, gradeRecordLabel, summarizeGrades, type GradeHistory as History } from "../lib/gradeHistory";

const countLabel = (count: number) => count.toLocaleString("en-US");

export function GradeHistory({ courseCode, roster, semester }: { courseCode: string | null; roster: string[][]; semester: string }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<History | null>(null);
  const [loading, setLoading] = useState(Boolean(courseCode));
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState("all");
  const [instructors, setInstructors] = useState<InstructorHistory>({});
  const [instructor, setInstructor] = useState("");
  const [namesFailed, setNamesFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    setInstructors({}); setInstructor(""); setNamesFailed(false);
    if (courseCode) void loadInstructors(courseCode, request.signal).then(data => {
      if (!request.signal.aborted) setInstructors(data);
    }).catch(() => { if (!request.signal.aborted) setNamesFailed(true); });
    setHistory(null); setFailed(false); setSelection("all"); setLoading(Boolean(courseCode));
    if (courseCode) void getGradeHistory(courseCode, request.signal).then(data => {
      if (!request.signal.aborted) setHistory(data);
    }).catch(() => { if (!request.signal.aborted) setFailed(true); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [courseCode, attempt]);
  const terms = instructor ? instructors[instructor] : history?.terms ?? [];
  const names = Object.keys(instructors).sort();
  const { matches, individual, possible, surnames, teams, missing } = gradeRoster(names, roster.map(team => team.map(name => gradeName(courseCode ?? "", name))), expanded);
  const selectedTerms = terms.filter(term => selection === "all" || gradeRecordKey(term) === selection);
  const includesCombinedHistory = terms.some(term => term.period);
  const summary = summarizeGrades(selectedTerms);
  const outsideRelease = Boolean(courseCode && !GRADE_SOURCE.units.includes(courseCode.slice(0, 2)));
  return <section className="grade-history" aria-label={`Grade history${courseCode ? ` for ${courseCode}` : ""}`} aria-busy={loading}>
    <div className="grade-history-heading"><div><h2>Grade history</h2>{courseCode && <p>{courseCode}</p>}</div>
      {history && <span className="grade-history-badge">{selectedTerms.length === 1 ? gradeRecordLabel(selectedTerms[0]) : includesCombinedHistory ? "All available history" : `${selectedTerms.length} semesters`}</span>}
    </div>
    {loading ? <p className="hint" role="status">Loading past grades…</p> : failed ? <p className="hint" role="status">Couldn't load past grades. <button className="filter-reset" onClick={() => setAttempt(value => value + 1)}>Try again</button></p> : !history ?
      <div><p className="hint">{outsideRelease ? `School ${courseCode!.slice(0, 2)} isn't included in the grade releases used here.` : "The released records don't include grades for this exact course listing."} {GRADE_SOURCE.coverageNote} Missing records do not mean a zero GPA.</p>
      </div> : <>
      {namesFailed && <p className="hint">Instructor breakdown unavailable. <button className="filter-reset" onClick={() => setAttempt(value => value + 1)}>Retry</button></p>}
      <div className="grade-pickers">
      {names.length > 0 && <div className="grade-term-picker">
        <div className="grade-roster-label">
          <label htmlFor={id}>Grades by instructor</label>
          {matches.length < names.length && <button type="button" aria-controls={id} aria-expanded={expanded} aria-label={expanded ? `Show only ${semester} instructors` : "Show instructors from all years"} onClick={() => {
            if (expanded && instructor && !matches.includes(instructor)) { setInstructor(""); setSelection("all"); }
            setExpanded(!expanded);
          }}>{expanded ? "This term" : "All years"}</button>}
        </div>
        <select id={id} className="input" value={instructor} onChange={e => { setInstructor(e.target.value); setSelection("all"); }}>
          <option value="">All instructors</option>
          {individual.map(name => <option key={name}>{name}</option>)}
          {possible.length > 0 && <optgroup label="Possible matches by surname">{possible.map(name => <option key={name}>{name}</option>)}</optgroup>}
          {surnames.length > 0 && <optgroup label="Surname only">{surnames.map(name => <option key={name}>{name}</option>)}</optgroup>}
          {teams.length > 0 && <optgroup label="Shared sections">{teams.map(name => <option key={name}>{name}</option>)}</optgroup>}
          {missing.length > 0 && <optgroup label="No matching grade history">
            {missing.map(name => <option key={name} disabled>{name} · No data</option>)}
          </optgroup>}
        </select>
        {!expanded && !matches.length && <small>No matching instructor records this term.</small>}
      </div>}
      {terms.length > 1 && <label className="grade-term-picker"><span>{includesCombinedHistory ? "Period" : "Semester"}</span><select className="input" aria-label={`Grade history period for ${courseCode}`} value={selection} onChange={e => setSelection(e.target.value)}>
        <option value="all">{includesCombinedHistory ? "All available history" : "All semesters"}</option>{terms.map(term => {
          const { gpa } = summarizeGrades([term]);
          return <option key={gradeRecordKey(term)} value={gradeRecordKey(term)}>{gradeRecordLabel(term)}{gpa == null ? "" : ` · ${gpa.toFixed(2)} GPA`}</option>;
        })}
      </select></label>}
      </div>
      {instructor && <p className="grade-scope">{teams.includes(instructor) ? "Shared section grades for this group as listed by Rutgers." : surnames.includes(instructor) ? "Rutgers listed only this surname. Different instructors may share it." : courseCode?.startsWith("01:640:") ? "Includes sections matched to the archived math lecture schedule." : "Sections listing only this instructor in archived schedules."} Terms with fewer than 10 letter grades are excluded.</p>}
      <div className="grade-summary" role="group" aria-label="Letter grade statistics">
        <div className={`grade-summary-gpa ${summary.gpa === null ? "" : `gpa-${gpaTone(summary.gpa)}`}`}><strong>{summary.gpa === null ? "—" : summary.gpa.toFixed(2)}</strong><span>Avg. GPA</span></div>
        <div><strong>{summary.aRate === null ? "—" : `${(summary.aRate * 100).toFixed(1)}%`}</strong><span>A rate</span></div>
        <div><strong>{countLabel(summary.letterGrades)}</strong><span>Grades</span></div>
      </div>
      {summary.letterGrades > 0 && summary.letterGrades < 20 && <p className="grade-caution">Small sample · Only {summary.letterGrades} letter {summary.letterGrades === 1 ? "grade" : "grades"} reported.</p>}
      {!instructor && summary.withdrawals != null && summary.reportedGrades && summary.reportedGrades > 0 ?
        <p className="grade-scope">{countLabel(summary.withdrawals)} withdrawals · {(100 * summary.withdrawals / summary.reportedGrades).toFixed(1)}% of {countLabel(summary.reportedGrades)} reported outcomes</p> :
        !instructor && summary.otherGrades != null && summary.otherGrades > 0 ?
          <p className="grade-scope">{countLabel(summary.otherGrades)} {summary.otherGrades === 1 ? "other outcome" : "other outcomes"} excluded from GPA</p> : null}
      {summary.letterGrades > 0 ? <div className="grade-distribution" role="list" aria-label="Letter grade distribution">
        {summary.distribution.map(({ grade, count, percent }) => <div className={`grade-distribution-row ${grade === "A" || grade === "B+" || grade === "B" ? "gpa-high" : grade === "C+" || grade === "C" ? "gpa-mid" : "gpa-low"}`} role="listitem" key={grade} aria-label={`${grade}: ${(percent * 100).toFixed(1)}%, ${countLabel(count)} grades`}>
          <span className="grade-letter">{grade}</span><span className="grade-track" aria-hidden="true"><span style={{ width: `${percent * 100}%` }} /></span><span className="grade-count">{countLabel(count)}</span><span className="grade-percent">{(percent * 100).toFixed(1)}%</span>
        </div>)}
      </div> : <p className="hint">No letter grades were reported for this selection.</p>}
    </>}
  </section>;
}
