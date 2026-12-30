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
  const matches: Section[] = [];
  const skipped: { section: Section; reason: string }[] = [];
  for (const section of rows) {
    let reason = "";
    if (rating && !matchesProfessorFilters(section, { minRating: rating })) {
      reason = matchesProfessorFilters(section, { requireRmpMatch: true }) ? "Below minimum rating" : "No RMP match";
    } else if (schedule && !schedulable(section)) reason = "Missing meeting times";
    else if (schedule && !fits(section, swap ? other : fixed, buffer)) reason = "Time or travel conflict";
    if (reason) skipped.push({ section, reason });
    else matches.push(section);
  }
  const tags = (sections: Section[]) => <div className="plan-tags">{sections.map(s=>
    <span key={s.index_number}>Sec {s.section_number}{fullyAsync(s) && " · Async"}</span>
  )}</div>;
  return <Sheet title="Filter & snipe" subtitle={`${matches.length} of ${rows.length} ${rows.length === 1 ? "section" : "sections"} ${matches.length === 1 ? "matches" : "match"}`} busy={busy} onClose={close}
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
      <strong>{matches.length ? "Sections to add" : "No sections match"}</strong>
      <small>{matches.length ? "Includes open and closed sections. Your existing snipes stay unchanged." :
        rating ? "Try a lower minimum rating." : "Check your schedule and travel time."}</small>
      {!matches.length && <button type="button" className="filter-reset" disabled={busy}
        onClick={()=>{setRating(0); choose(""); setSwap(false); setBuffer(MIN_TRAVEL)}}>Clear preferences</button>}
    </div>
    {matches.length > 0 && tags(matches.slice(0, 8))}
    {matches.length > 8 && <details className="plan-matches">
      <summary>More matches ({matches.length - 8})</summary>{tags(matches.slice(8))}
    </details>}
    {!!skipped.length && <details className="plan-matches skipped-sections">
      <summary>Why {skipped.length} {skipped.length === 1 ? "section was" : "sections were"} skipped</summary>
      {skipped.map(({section,reason}) => <div key={section.index_number}>
        <strong>Sec {section.section_number}</strong><span>{reason}</span>
      </div>)}
    </details>}
  </Sheet>;
}
