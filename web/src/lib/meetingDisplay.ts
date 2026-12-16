import type { MeetingTime } from "../types/db";
import { DAY_LABELS, formatMilitaryTime } from "./time";
import { LOCATION_OPTIONS } from "./campus";

const locations = new Map(LOCATION_OPTIONS.map(({ value, label }) => [value, label]));

export function meetingLines(meetings: MeetingTime[]) {
  const groups = new Map<string, { days: string[]; time: string; campus: string }>();
  for (const m of meetings) {
    const start = formatMilitaryTime(m.start), end = formatMilitaryTime(m.end);
    const time = start && end ? `${start} – ${end}` : !m.day && m.campus === "ONLINE" ? "Asynchronous" : "Time TBA";
    const location = locations.get(m.campus ?? "") ?? m.campus;
    const room = [m.building, m.room].filter(Boolean).join("-");
    const campus = [location, room].filter(Boolean).join(" · ");
    const key = [time, campus].join("|");
    const group = groups.get(key) ?? { days: [], time, campus };
    const day = m.day ? DAY_LABELS[m.day] ?? m.day : "";
    if (day && !group.days.includes(day)) group.days.push(day);
    groups.set(key, group);
  }
  if (!groups.size) return [{ days: "", time: "No regular meeting time", campus: "" }];
  return Array.from(groups.values(), g => ({ ...g, days: g.days.join(" / ") }));
}

export function creditsLabel(credits: number | null): string | null {
  if (credits == null) return null;
  return `${credits} credit${credits === 1 ? "" : "s"}`;
}
