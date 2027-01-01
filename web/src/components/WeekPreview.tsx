import { useState } from "react";
import { DAY_LABELS, DAY_NAMES } from "../lib/time";
import { weekPlan } from "../lib/week";
import { getActiveScheduleId, listSchedules } from "../lib/schedule";
import type { SectionWithCourse } from "../types/db";
import { CAMPUS_PICKER_OPTIONS, normalizeCampusName } from "../lib/campus";
import "./week.css";

function shortLabel(label: string, lanes: number) {
  label = label.replace(/\s+·\s+\w+$/, "");
  const words = label.trim().split(/\s+/);
  if (lanes > 1) return words[0].slice(0,1).toUpperCase();
  if (label.length <= 6) return label;
  if (words.length > 1) return words.map(w => w.slice(0,1)).join("").slice(0,4).toUpperCase();
  return label.slice(0,4) + "…";
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && hours + "h", rest && rest + "m"].filter(Boolean).join(" ");
}

function clock(minute: number) {
  const h = Math.floor(minute / 60);
  return (h % 12 || 12) + ":" + String(minute % 60).padStart(2, "0") + (h % 24 < 12 ? " AM" : " PM");
}

export default function WeekPreview({ section, buffer, draft }: { section?: SectionWithCourse; buffer?: number; draft?: import("../lib/schedule").ScheduleBlock[] }) {
  const [saved] = useState(() => {
    try {
      const sets = listSchedules();
      return { sets, id: getActiveScheduleId(sets) };
    } catch { return null; }
  });
  const [id, setId] = useState(saved?.id);
  const [selected, setSelected] = useState("");
  if (!saved) return <p role="alert">Couldn’t read your saved schedule. Check browser storage and try again.</p>;
  const schedule = draft ? {name:"Suggested week", blocks:draft} : saved.sets.find(s => s.id === id)!;
  const plan = weekPlan(schedule.blocks, section, buffer);
  const { first, last, weekdays, days, alerts } = plan;
  const active = weekdays.includes(selected) ? selected :
    weekdays.find(day => days.get(day)?.some(r => r.proposed)) ?? weekdays.find(day => days.has(day)) ?? "M";

  const campuses = new Set([...days.values()].flatMap(rows => rows.map(row => normalizeCampusName(row.campus))));
  const hours = last - first;
  return <div className="week-preview">
    <div className="week-legend">
      {!draft && saved.sets.length > 1 ? <select className="input" value={id} onChange={e => { setId(e.target.value); setSelected(""); }} aria-label="Preview against schedule">
        {saved.sets.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select> : <strong>{schedule.name}</strong>}
      {section && <span>Proposed section</span>}
    </div>
    {plan.replaced && <p className="sheet-hint">Previewing a swap for the same course. Your saved schedule is unchanged.</p>}
    {section && !schedule.blocks.length && <p className="sheet-hint">Add your current classes in My Schedule to check for conflicts.</p>}
    {plan.asyncOnly && <p className="sheet-hint">Asynchronous online meeting · No fixed time</p>}
    {plan.untimed > 0 && <p className="week-warning">Some times are unavailable. Conflict checks are incomplete.</p>}
    {alerts.map(line => <p key={line} className="week-warning">{line}</p>)}
    {!alerts.length && !plan.untimed && section && schedule.blocks.length > 0 && <p className="week-clear">No overlapping class times</p>}
    {days.size > 0 && <>
      <div className="week-campus-key">
        {CAMPUS_PICKER_OPTIONS.filter(c => campuses.has(c.value)).map(c =>
          <span key={c.value} data-campus={c.value}>{c.label}</span>)}
      </div>
      <div className="week-grid" style={{ gridTemplateColumns: "34px repeat(" + weekdays.length + ",minmax(0,1fr))" }}>
        <div className="week-axis" aria-hidden="true">
          {Array.from({length:hours},(_,i) => <span key={i} style={{top:(i/hours*100)+"%"}}>{(first+i)%12 || 12}{first+i < 12 ? "a" : "p"}</span>)}
        </div>
        {weekdays.map(day => <button type="button" key={day} className="week-day" aria-pressed={active === day}
          onClick={() => setSelected(day)} aria-label={DAY_NAMES[day] + ", " + (days.get(day)?.length ?? 0) + (days.get(day)?.length === 1 ? " meeting" : " meetings")}>
          <strong>{DAY_LABELS[day]}</strong>
          <span className="day-track" style={{height:Math.max(284,hours*30), backgroundSize:"100% " + (100/hours) + "%"}}>
            {days.get(day)?.map((row,i) => <span key={i} className="week-block" data-new={row.proposed} data-campus={normalizeCampusName(row.campus)}
              title={row.label + " · " + clock(row.start) + " – " + clock(row.end)} data-overlap={row.conflict} aria-hidden="true" style={{
                top:(row.start/60-first)/hours*100+"%",height:(row.end-row.start)/60/hours*100+"%",
                left:row.lane/row.width*100+"%",width:100/row.width+"%"
              }}>{shortLabel(row.label, row.width)}
                <span className="week-start">{clock(row.start).replace(/ (A|P)M$/, (_, period: string) => period.toLowerCase())}</span>
              </span>)}
          </span>
        </button>)}
      </div>
      <div className="week-agendas" aria-live="polite">
        {weekdays.map(day => {
          const events = days.get(day) ?? [];
          let latestEnd = 0;
          return <div className="week-agenda" key={day} aria-hidden={day !== active}>
            <h3>{DAY_NAMES[day]} <span>{events.length === 1 ? "1 meeting" : events.length ? events.length + " meetings" : "No meetings"}</span></h3>
            {events.map((row, i) => {
              const campus = normalizeCampusName(row.campus);
              const place = CAMPUS_PICKER_OPTIONS.find(c => c.value === campus)?.label ?? row.campus;
              const gap = i ? row.start - latestEnd : 0;
              latestEnd = Math.max(latestEnd, row.end);
              return <div key={i}>
                {gap > 0 && <small className="week-gap">{duration(gap)} break</small>}
                <div className="week-meeting" data-campus={campus}>
                  <div className="week-times">{clock(row.start)}<span>{clock(row.end)}</span></div>
                  <div className="week-entry" data-new={row.proposed}>
                    <strong>{row.label}</strong>
                    <span>{place && place + " · "}{duration(row.end - row.start)}</span>
                  </div>
                </div>
              </div>;
            })}
          </div>;
        })}
      </div>
    </>}
    {plan.online.length > 0 && <div className="week-agenda">
      <h3>Online · No fixed time</h3>
      {plan.online.map(b=><div key={b.id}><div className="week-entry" data-campus="ONLINE"><strong>{b.label}</strong></div></div>)}
    </div>}
  </div>;
}
