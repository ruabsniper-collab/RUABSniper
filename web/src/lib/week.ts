import type { SectionWithCourse } from "../types/db";
import type { ScheduleBlock } from "./schedule";
import { DAY_LABELS, militaryToMinutes } from "./time";
import { normalizeCampusName } from "./campus";

type Event = {
  label: string; day: string; start: number; end: number; campus?: string | null;
  proposed: boolean; lane: number; width: number; conflict: boolean;
};

function minutes(raw: string | null) {
  return raw && /^(?:[01]?\d|2[0-3])[0-5]\d$/.test(raw) ? militaryToMinutes(raw) : null;
}

// Position only the intersecting cluster side by side. A later, separate
// meeting should still get the entire weekday column.
function packDay(rows: Event[]) {
  rows.sort((a,b) => a.start - b.start || b.end - a.end);
  let lanes: number[] = [], cluster: Event[] = [];
  function finish() {
    for (const row of cluster) row.width = lanes.length;
    lanes = [];
    cluster = [];
  }
  for (const row of rows) {
    if (lanes.every(end => end <= row.start)) finish();
    const free = lanes.findIndex(end => end <= row.start);
    row.lane = free < 0 ? lanes.length : free;
    lanes[row.lane] = row.end;
    cluster.push(row);
  }
  finish();
  return rows;
}

export function weekPlan(blocks: ScheduleBlock[], section?: SectionWithCourse, buffer = 30) {
  const courseKey = section && section.courses.subject_code + ":" + section.courses.course_number;
  const days = new Map<string, Event[]>();
  let untimed = 0, replaced = false, asyncOnly = false;
  function insert(day: string | null, from: string | null, to: string | null, label: string, campus: string | null | undefined, proposed: boolean) {
    const start = minutes(from), end = minutes(to);
    if (!day || !Object.hasOwn(DAY_LABELS, day) || start == null || end == null || start >= end) {
      if (proposed && !day && !from && !to && campus === "ONLINE") asyncOnly = true;
      else untimed++;
      return;
    }
    const rows = days.get(day) ?? [];
    rows.push({ day, start, end, label, campus, proposed, lane: 0, width: 1, conflict: false });
    days.set(day, rows);
  }
  for (const b of blocks) {
    if (courseKey && b.courseKey === courseKey) { replaced = true; continue; }
    insert(b.day, b.start, b.end, b.label, b.campus, false);
  }
  if (section && !section.meeting_times.length) untimed++;
  for (const m of section?.meeting_times ?? []) insert(m.day, m.start, m.end, section!.courses.title, m.campus, true);

  const alerts = new Set<string>();
  const transfers = new Map<string, number[]>();
  for (const [day, rows] of days) {
    packDay(rows);
    for (const added of rows.filter(r => r.proposed)) {
      for (const other of rows.filter(r => !r.proposed)) {
        const gap = Math.max(added.start - other.end, other.start - added.end);
        const campusOf = (name?: string | null) => normalizeCampusName(name) ?? name?.trim().toUpperCase();
        const from = campusOf(added.campus), to = campusOf(other.campus);
        if (gap < 0) {
          added.conflict = other.conflict = true;
          alerts.add(DAY_LABELS[day] + " · Overlaps " + other.label);
        } else if (buffer > 0 && gap <= buffer && from && to && from !== to && from !== "ONLINE" && to !== "ONLINE") {
          const key = DAY_LABELS[day] + " · " + other.label;
          const gaps = transfers.get(key) ?? [];
          gaps.push(gap);
          transfers.set(key, gaps);
        }
      }
    }
  }
  for (const [label, gaps] of transfers) {
    alerts.add(label + " · " + gaps.join(" & ") + " min between campuses");
  }
  const weekdays = Object.keys(DAY_LABELS).filter((day,i) => i < 5 || days.has(day));
  const rows = [...days.values()].flat();
  const first = Math.floor(Math.min(9 * 60, ...rows.map(r => r.start)) / 60);
  const last = Math.ceil(Math.max(17 * 60, ...rows.map(r => r.end)) / 60);
  return { first, last, days, weekdays, replaced, untimed, asyncOnly, alerts: [...alerts] };
}
