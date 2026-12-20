import { useState } from "react";
import type { SectionWithCourse as Section } from "../types/db";
import { listSchedules, type ScheduleSet } from "../lib/schedule";
import { fits, schedulable, fullyAsync, retainedBlocks } from "../lib/plan";
import { matchesProfessorFilters } from "../lib/courseSearch";
import { MIN_TRAVEL } from "../lib/campus";
import { Sheet } from "./Sheet";
import { TravelGap } from "./TravelGap";
import "./planning.css";

export function ScheduleChoice({sets,id,choose}:{sets:ScheduleSet[];id:string;choose:(id:string)=>void}) {
  return <label className="plan-field">Check conflicts against
    <select className="input" value={id} onChange={e=>choose(e.target.value)}>
      <option value="">No schedule selected</option>
      {sets.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  </label>;
}

export function SmartSnipe({rows,busy,disabled,save,close}:{
  rows:Section[]; busy:boolean; disabled:boolean; save:(rows:Section[])=>void; close:()=>void;
}) {
  const [sets] = useState(()=>{try{return listSchedules()}catch{return null}});
  const [id,choose] = useState("");
  const [buffer,setBuffer] = useState(MIN_TRAVEL);
  const [rating,setRating] = useState(0);
  const [swap,setSwap] = useState(false);
  const schedule = sets?.find(s=>s.id===id);
  const fixed = schedule?.blocks ?? [];
  const other = retainedBlocks(fixed,rows);
  const matches = rows.filter(s=>schedule ? fits(s,swap?other:fixed,buffer,rating) :
    !rating || matchesProfessorFilters(s,{minRating:rating}));
  const unknown = rows.filter(s=>!schedulable(s)).length;
  const tags = <div className="plan-tags">{matches.map(s=><span key={s.index_number}>Sec {s.section_number}{fullyAsync(s) && " · Async"}</span>)}</div>;
  return <Sheet title="Smart snipe" subtitle={rows[0]?.courses.title} busy={busy} onClose={close}
    actions={<button className="btn" disabled={busy || disabled || !matches.length} onClick={()=>save(matches)}>
      {busy ? "Saving…" : matches.length ? "Snipe "+matches.length+(matches.length===1?" section":" sections") : "No matching sections"}
    </button>}>
    <fieldset className="plan-form" disabled={busy}>
      <label className="plan-field">Minimum professor rating
        <select className="input" value={rating} onChange={e=>setRating(Number(e.target.value))}>
          <option value={0}>Any rating</option>
          {[3,3.5,4,4.5].map(n=><option key={n} value={n}>{n}+ on RMP</option>)}
        </select>
      </label>
      {sets ? <ScheduleChoice sets={sets} id={id} choose={v=>{choose(v);setSwap(false)}}/> :
        <p role="alert">Saved schedules unavailable. No conflict checks.</p>}
      {sets && !schedule && <small className="plan-help">Select a schedule to skip sections that conflict with your classes.</small>}
      {schedule && !fixed.length && <small className="plan-help">This schedule has no classes to check.</small>}
      {fixed.some(b=>!b.asynchronous) && !rows.every(fullyAsync) && <TravelGap value={buffer} change={setBuffer}/>}
      {fixed.length!==other.length && <label className="plan-check"><input type="checkbox" checked={swap}
        onChange={e=>setSwap(e.target.checked)}/>Ignore my current section of this course</label>}
    </fieldset>
    <div className="plan-summary" role="status">
      <strong>{matches.length} of {rows.length} sections match</strong>
      <small>Includes open and closed sections. Existing snipes stay unchanged.</small>
      {schedule && unknown>0 && <small>Excluded {unknown} without complete meeting times.</small>}
    </div>
    {matches.length > 8 ? <details className="plan-matches">
      <summary>View matching sections</summary>{tags}
    </details> : tags}
  </Sheet>;
}
