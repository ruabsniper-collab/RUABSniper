import { useState } from "react";
import { CAMPUS_PICKER_OPTIONS } from "../lib/campus";
import { addScheduleBlocks, courseKeyFromLabel, editScheduleBlock, getScheduleById, sameMeeting, type ScheduleBlock } from "../lib/schedule";
import { DAY_LABELS, formatMilitaryTime, parseTimeToMilitary } from "../lib/time";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";

// Common Spring 2027 New Brunswick timetable slots. Both ends stay editable.
const SLOTS = [
  { label: "80 minutes", times: ["0830-0950", "1020-1140", "1210-1330", "1400-1520", "1550-1710", "1740-1900", "1930-2050"] },
  { label: "3 hours", times: ["0830-1130", "1020-1320", "1210-1510", "1400-1700", "1740-2040", "1800-2100"] },
];

function clock(value?: string) {
  return value ? value.slice(0, 2) + ":" + value.slice(2) : "";
}

type Props = {
  scheduleId: string;
  block?: ScheduleBlock;
  onSaved: () => void;
  onCancel?: () => void;
};

export function ScheduleEditor({ scheduleId, block, onSaved, onCancel }: Props) {
  const [label, setLabel] = useState(block?.label ?? "");
  const [days, setDays] = useState([block?.day ?? "M"]);
  const [start, setStart] = useState(clock(block?.start));
  const [end, setEnd] = useState(clock(block?.end));
  const [campus, setCampus] = useState(block?.campus ?? "");
  const [error, setError] = useState("");
  const range = start.replace(":", "") + "-" + end.replace(":", "");

  function submit() {
    const from = parseTimeToMilitary(start), until = parseTimeToMilitary(end);
    if (!label.trim()) return setError("Enter a course name.");
    if (!days.length) return setError("Select a meeting day.");
    if (!from || !until) return setError("Choose a time slot or enter both times.");
    if (until <= from) return setError("End time must be later than start time.");
    try {
      const current = getScheduleById(scheduleId);
      const proposed = days.map(day => ({
        label: label.trim(), day, start: from, end: until, campus: campus || undefined,
        // An imported course key must not conceal conflicts for a replacement class.
        courseKey: courseKeyFromLabel(label) ?? (label.trim().toUpperCase() === block?.label.toUpperCase() ? block?.courseKey : undefined),
      }));
      const fresh = proposed.filter(meeting => !current.blocks.some(other => other.id !== block?.id && sameMeeting(other, meeting)));
      if (!fresh.length) return setError("This meeting is already on your schedule.");
      if (block) editScheduleBlock(scheduleId, block.id, fresh[0]);
      else addScheduleBlocks(fresh, scheduleId);
      const skipped = proposed.length - fresh.length;
      showToast(block ? "Meeting updated" : skipped ? `Added ${fresh.length} · ${skipped} already saved` : `Added ${label.trim()}`, "success");
    } catch {
      return setError("Couldn’t save this meeting. Check your device storage and try again.");
    }
    haptic("confirm");
    setLabel(""); setStart(""); setEnd(""); setError("");
    onSaved();
  }

  return <form className="schedule-form" onSubmit={e => { e.preventDefault(); submit(); }}
    onChange={() => setError("")} aria-label={block ? "Edit meeting" : "Add a class manually"}>
    <label><span>Course name</span>
      <input className="input" placeholder="e.g. CS 111 or 01:198:111" value={label} onChange={e => setLabel(e.target.value)} />
    </label>
    <div>
      <span className="agenda-caption">{block ? "Meeting day" : "Meeting days · Select all that apply"}</span>
      <div className="schedule-days" role="group" aria-label="Meeting days">
        {Object.entries(DAY_LABELS).map(([day, name]) =>
          <button key={day} type="button" className={days.includes(day) ? "day-chip active" : "day-chip"} aria-pressed={days.includes(day)}
            onClick={() => {
              setError("");
              setDays(old => block ? [day] : old.includes(day) ? old.filter(d => d !== day) : [...old, day]);
            }}>{name}</button>)}
      </div>
    </div>
    <label><span>Quick fill</span>
      <select className="input" value={SLOTS.some(s => s.times.includes(range)) ? range : ""}
        onChange={e => {
          const [from, until] = e.target.value.split("-");
          setStart(clock(from)); setEnd(clock(until));
        }}>
        <option value="">{start || end ? "Custom time" : "Choose a Rutgers time slot"}</option>
        {SLOTS.map(group => <optgroup key={group.label} label={group.label}>
          {group.times.map(time => <option key={time} value={time}>{time.split("-").map(t => formatMilitaryTime(t)).join(" – ")}</option>)}
        </optgroup>)}
      </select>
    </label>
    <div className="schedule-times">
      <label><span>Start time</span><input className="input" type="time" step={60} value={start} onChange={e => setStart(e.target.value)} /></label>
      <label><span>End time</span><input className="input" type="time" step={60} value={end} onChange={e => setEnd(e.target.value)} /></label>
    </div>
    <label><span>Campus</span>
      <select className="input" value={campus} onChange={e => setCampus(e.target.value)}>
        <option value="">Optional</option>
        {CAMPUS_PICKER_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
      </select>
    </label>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="agenda-save">
      {onCancel && <button className="btn btn-secondary" type="button" onClick={onCancel}>Cancel</button>}
      <button className="btn" type="submit">{block ? "Save changes" : "Add to my schedule"}</button>
    </div>
  </form>;
}
