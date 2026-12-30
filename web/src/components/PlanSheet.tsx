import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { SectionWithCourse as Section } from "../types/db";
import { getWatchedSections } from "../lib/courses";
import { groupByCourse } from "../lib/snipeGroups";
import { asynchronous, courseKey, optimize, retainedBlocks, schedulable, fullyAsync, verifiedRating, type Goal } from "../lib/plan";
import { savePlan, type ScheduleSet } from "../lib/schedule";
import { DAY_LABELS } from "../lib/time";
import { MIN_TRAVEL } from "../lib/campus";
import { termKey, termLabel } from "../lib/term";
import { showToast } from "../lib/toast";
import { Sheet } from "./Sheet";
import { StarIcon } from "./icons";
import { ScheduleChoice } from "./SmartSnipe";
import { TravelGap } from "./TravelGap";
import WeekPreview from "./WeekPreview";
import "./planning.css";

type Props = {schedules:ScheduleSet[];close:()=>void};
export default function PlanSheet(props:Props) {
  const [rows,setRows] = useState<Section[]>([]);
  const [status,setStatus] = useState<"loading" | "missing" | "empty" | "failed">("loading");
  const [missing,setMissing] = useState(0);
  const [attempt,retry] = useState(0);
  useEffect(()=>{
    let active = true;
    getWatchedSections("planning").then(data=>{
      if (!active) return;
      const available = data.flatMap(r=>r.section ? [r.section] : []);
      setRows(available);
      setMissing(data.length-available.length);
      if (!available.length) setStatus(data.length ? "missing" : "empty");
    }).catch(()=>{if(active) setStatus("failed")});
    return ()=>{active=false};
  },[attempt]);
  if (!rows.length) return <Sheet title="Build a schedule" onClose={props.close}>
    <p role="status">{status === "empty" ? <>Tap <strong>Notify me</strong> on each section you’d consider in Search. Then come back here to build a schedule from your snipes.</>
      : status === "missing" ? "Course details are unavailable."
      : status === "failed" ? "Couldn’t load snipes." : "Loading snipes…"}</p>
    {status === "empty" ? <Link className="btn" to="/" onClick={props.close}>Find courses</Link>
      : status !== "loading" && <button className="btn" onClick={()=>{setStatus("loading");retry(n=>n+1)}}>Try again</button>}
  </Sheet>;
  return <Planner {...props} rows={rows} missing={missing}/>;
}

function Planner({rows,missing,schedules,close}:Props & {rows:Section[];missing:number}) {
  const terms = new Map(rows.map(s=>{
    const t={year:s.term_year,code:s.term_code};
    return [termKey(t),termLabel(t)];
  }));
  const [term,setTerm] = useState([...terms.keys()][0]);
  const [id,choose] = useState("");
  const [selected,setSelected] = useState<string[]>([]);
  const [goal,setGoal] = useState<Goal>("rating");
  const [buffer,setBuffer] = useState(MIN_TRAVEL);
  const [dayOff,setDayOff] = useState("");
  const [result,setResult] = useState<ReturnType<typeof optimize>>();
  const [pick,setPick] = useState(0);
  const [name,setName] = useState("");
  const groups = groupByCourse(rows.filter(s=>termKey({year:s.term_year,code:s.term_code})===term),s=>s);
  const available = (s:Section)=> schedulable(s) && (!dayOff || !s.meeting_times.some(m=>m.day===dayOff));
  const chosen = groups.filter(g=>selected.includes(g.key));
  const fixed = schedules.find(s=>s.id===id)?.blocks ?? [];
  const keep = retainedBlocks(fixed,chosen.map(g=>g.first!));
  const plan = result?.plans[pick];
  const differences = plan?.sections.filter((s,i)=>result?.plans.some(other=>
    other.sections[i].index_number!==s.index_number));
  function save(){
    if (!plan) return;
    try {
      const saved = savePlan(plan.blocks, name);
      showToast("Saved “"+saved+"” in My Schedule","success");
      close();
    }
    catch { showToast("Couldn’t save the schedule on this device."); }
  }

  if (plan && result) return <Sheet key="results" title="Review schedule" subtitle={terms.get(term)} onClose={close}
    actions={<><button className="btn btn-secondary" onClick={()=>setResult(undefined)}>Edit</button>
      <button className="btn" onClick={save}>Save as new</button></>}>
    {result.plans.length>1 && <div className="plan-switch plan-options" role="group" aria-label="Schedule options">{result.plans.map((option,i)=>{
      const days = new Set(option.blocks.filter(b=>!b.asynchronous).map(b=>b.day)).size;
      const ratings = option.sections.flatMap(s => {
        const r = verifiedRating(s);
        return r ? [r.avg_rating] : [];
      });
      const average = ratings.length ? (ratings.reduce((a,b)=>a+b,0)/ratings.length).toFixed(1) : null;
      return <button key={i} aria-pressed={pick===i} onClick={()=>setPick(i)}>
        Option {i+1}
        <small>{days ? days+(days===1?" day":" days") : "Async"}{average && <> · <StarIcon /> {average}</>}</small>
      </button>;
    })}</div>}
    {!!differences?.length && <div className="plan-diff" aria-live="polite">
      <span>Sections that vary by option</span>
      {differences.map(s=><div key={s.index_number}><strong>{s.courses.title}</strong> <b>Sec {s.section_number}</b></div>)}
    </div>}
    <label className="plan-name">Schedule name <span>(optional)</span>
      <input className="input" placeholder="e.g. Spring mornings" value={name}
        onChange={e=>setName(e.target.value)} enterKeyHint="done"/>
    </label>
    <WeekPreview key={pick} draft={plan.blocks} buffer={buffer}/>
    <p className="plan-note">Seats can change. Saving a plan does not register you.</p>
    {plan.sections.map(s=>{
      const r = verifiedRating(s);
      return <div className="plan-row" key={s.index_number}>
      <strong>{s.courses.title} · {s.section_number}</strong>
        {!fullyAsync(s) && s.meeting_times.some(asynchronous) && <small>Also online · No fixed time</small>}
      <small>#{s.index_number} · {[...new Set(s.instructors)].join(" / ") || "Staff"}{r ? <> · <StarIcon /> {r.avg_rating.toFixed(1)} ({r.num_ratings})</> : ""}</small>
    </div>;
    })}
  </Sheet>;

  const blocked = chosen.filter(g=>!g.rows.some(available));
  return <Sheet title="Build a schedule" subtitle="Choose up to eight courses from your sniped sections." onClose={close}
    actions={<button className="btn" disabled={!chosen.length || !!blocked.length} onClick={()=>{
      setPick(0);
      setResult(optimize(chosen.map(g=>g.rows.filter(available)),keep,goal,buffer));
    }}>Find schedules{chosen.length ? ` · ${chosen.length} ${chosen.length === 1 ? "course" : "courses"}` : ""}</button>}>
    <div className="plan-form" onChange={()=>setResult(undefined)}>
      {terms.size>1 ? <select className="input" value={term} aria-label="Semester"
        onChange={e=>{setTerm(e.target.value);setSelected([])}}>
        {[...terms].map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select> : <strong>{terms.get(term)}</strong>}
      {!!missing && <small>{missing} snipes unavailable in the catalog.</small>}
      <div className="plan-courses">{groups.map(g=>{
        const checked = selected.includes(g.key);
        const count = g.rows.filter(available).length;
        return <label key={g.key}>
          <input type="checkbox" checked={checked} disabled={!checked && (!count || selected.length>=8)}
            onChange={()=>setSelected(checked ? selected.filter(k=>k!==g.key) : [...selected,g.key])}/>
          <span>{g.first!.courses.title}<small>{courseKey(g.first!)} · {count === g.rows.length
            ? `${count} ${count === 1 ? "section" : "sections"}`
            : `${count} of ${g.rows.length} eligible`}</small></span>
        </label>
      })}</div>
      <fieldset className="plan-priority">
        <legend>Prioritize</legend>
        <div className="plan-switch">
          {([["rating","Highest RMP"],["days","Fewer days"],["late","Later starts"]] as const).map(([value,label])=>
            <button type="button" key={value} aria-pressed={goal===value}
              onClick={()=>{setGoal(value);setResult(undefined)}}>{label}</button>)}
        </div>
      </fieldset>
      <ScheduleChoice sets={schedules} id={id} choose={choose}/>
      {keep.length!==fixed.length && <small>Selected courses replace their existing meetings in the new plan only.</small>}
      <details className="plan-preferences">
        <summary>Day off &amp; travel time
          {(dayOff || buffer !== MIN_TRAVEL) && <small>{[DAY_LABELS[dayOff], buffer !== MIN_TRAVEL && buffer + " min"].filter(Boolean).join(" · ")}</small>}
        </summary>
        <label>No new classes on<select className="input" value={dayOff} onChange={e=>setDayOff(e.target.value)}>
          <option value="">No preference</option>
          {Object.entries(DAY_LABELS).map(([d,label])=><option key={d} value={d}>{label}</option>)}
        </select></label>
        <TravelGap value={buffer} change={setBuffer}/>
      </details>
      {!!blocked.length && <p role="status">No eligible sections for {blocked.map(g=>g.first!.courses.title).join(", ")}.</p>}
      {result && <p role="status">{result.limited ? "No fit in the combinations checked." : "No compatible week found."} Try adding more section choices or removing a course.</p>}
    </div>
  </Sheet>;
}
