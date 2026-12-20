import { MIN_TRAVEL } from "../lib/campus";
import { useMemo, useState } from "react";
import type { SectionWithCourse } from "../types/db";
import { groupByCourse } from "../lib/snipeGroups";
import { optimize, type Goal } from "../lib/plan";
import { getActiveSchedule, savePlan } from "../lib/schedule";
import { DAY_LABELS, formatMilitaryTime } from "../lib/time";
import { termKey, termLabel } from "../lib/term";
import { showToast } from "../lib/toast";
import { Sheet } from "./Sheet";
import { TravelGap } from "./BulkSnipes";
import WeekPreview from "./WeekPreview";

export default function PlanSheet({rows,close}:{rows:SectionWithCourse[];close:()=>void}) {
  // Freeze choices while the seat refresh runs. Plans don't promise open seats.
  const [schedule] = useState(()=>{try{return getActiveSchedule();}catch{return null;}});
  if (!schedule) return <Sheet title="Plan my week" onClose={close}>Couldn’t read your saved schedule. Check browser storage.</Sheet>;
  return <Planner rows={rows} close={close} schedule={schedule}/>;
}

function Planner({rows,close,schedule}:{rows:SectionWithCourse[];close:()=>void;schedule:ReturnType<typeof getActiveSchedule>}) {
  const [goal,setGoal] = useState<Goal>("days");
  const [buffer,setBuffer] = useState(MIN_TRAVEL);
  const [dayOff,setDayOff] = useState("");
  const [include,setInclude] = useState(!!schedule.blocks.length);
  const [pick,setPick] = useState(0);
  const [omit,setOmit] = useState<string[]>([]);
  const semesters = useMemo(() => {
    const map = new Map<string,SectionWithCourse[]>();
    for (const s of rows) {
      const key = termKey({year:s.term_year,code:s.term_code});
      if (!map.has(key)) map.set(key,[]);
      map.get(key)!.push(s);
    }
    return map;
  },[rows]);
  const [term,setTerm] = useState([...semesters.keys()][0]);
  const groups = useMemo(()=>groupByCourse(semesters.get(term)!,s=>s),[term,semesters]);
  const selected = useMemo(()=>groups.filter(g=>!omit.includes(g.key)),[groups,omit]);
  const {plans,limited} = useMemo(()=>optimize(selected.map(g=>dayOff
    ? g.rows.filter(s=>!s.meeting_times.some(m=>m.day===dayOff)) : g.rows),include?schedule.blocks:[],goal,buffer),
    [selected,include,schedule,goal,buffer,dayOff]);
  const plan = plans[pick] ?? plans[0];
  function save(){
    try {
      savePlan(plan.blocks);
      showToast("Saved a new schedule in My Schedule","success");
      close();
    } catch { showToast("Couldn’t save on this device."); }
  }
  return <Sheet title="Plan my week" subtitle="One section per course from your snipes. Includes closed sections."
    onClose={close} actions={plan && <button className="btn" onClick={save}>Save as new schedule</button>}>
    <div onChange={()=>setPick(0)}>
      {semesters.size>1 && <select className="input" aria-label="Semester" value={term} onChange={e=>{setTerm(e.target.value);setOmit([])}}>
        {[...semesters].map(([key,[s]])=><option key={key} value={key}>{termLabel({year:s.term_year,code:s.term_code})}</option>)}
      </select>}
      <details className="plan-choices" open={selected.length>8 || undefined}>
        <summary>{selected.length} {selected.length===1?"course":"courses"} selected</summary>
        {groups.map(g=><label key={g.key}><input type="checkbox" checked={!omit.includes(g.key)}
          onChange={e=>setOmit(e.target.checked?omit.filter(k=>k!==g.key):[...omit,g.key])}/>{g.first!.courses.title}</label>)}
      </details>
      {!!schedule.blocks.length && <label className="plan-check"><input type="checkbox" checked={include}
        onChange={e=>setInclude(e.target.checked)}/>Keep classes in “{schedule.name}”</label>}
      <div className="plan-controls">
        <label>Prioritize<select className="input" value={goal} onChange={e=>setGoal(e.target.value as Goal)}>
          <option value="days">Fewer days</option><option value="rating">Higher RMP</option><option value="late">Later starts</option>
        </select></label>
        <TravelGap value={buffer} change={setBuffer}/>
        <label>No new classes on<select className="input" value={dayOff} onChange={e=>setDayOff(e.target.value)}>
          <option value="">No preference</option>
          {Object.entries(DAY_LABELS).map(([day,label])=><option key={day} value={day}>{label}</option>)}
        </select></label>
      </div>
    </div>
      <p className="plan-note">Only posted meeting times are used. Travel checks need both campuses.</p>
    {!plan ? <p role="status">{!selected.length || selected.length>8 ? "Select 1–8 courses." :
      (limited ? "No fit found in the combinations checked." : "No matching schedule.") + " Try removing a course or relaxing a preference."}</p> :
      <><div className="plan-tags">{plans.map((p,i)=><button key={i} aria-pressed={plan===p} onClick={()=>setPick(i)}>Option {i+1}</button>)}</div>
      <WeekPreview draft={plan.blocks} buffer={buffer}/>
      {plan.sections.map(s=><div className="plan-row" key={s.index_number}>
        <strong>{s.courses.title} · {s.section_number}</strong>
        <small>#{s.index_number} · {s.instructors.join(", ") || "Staff"}{s.professorRating?.avg_rating ? " · ★ "+s.professorRating.avg_rating : ""}</small>
        {s.meeting_times.map((m,i)=><div key={i}>{DAY_LABELS[m.day!]} {formatMilitaryTime(m.start)} – {formatMilitaryTime(m.end)} {m.campus}</div>)}
      </div>)}</>}
  </Sheet>;
}
