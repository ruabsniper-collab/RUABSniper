import { useRef, useState } from "react";
import { showToast } from "../lib/toast";
import { useVerifiedOpen } from "../lib/useVerifiedOpen";
import type { SectionWithCourse } from "../types/db";
import { RatingBadge } from "./RatingBadge";
import { ClockIcon, PersonIcon } from "./icons";
import { DAY_LABELS, formatMilitaryTime } from "../lib/time";
import { haptic } from "../lib/haptics";
import { buildWebRegUrl } from "../lib/webReg";
import { GradeBadge } from "./GradeBadge";

// A campus of "ONLINE" with no day/time is asynchronous (no live meeting) —
// see isAsyncMeeting()'s comment in lib/courses.ts for how that was verified.
function meetingLabel(m: SectionWithCourse["meeting_times"][number]): string {
  const campus = m.campus ? ` (${m.campus === "ONLINE" ? "Online" : m.campus})` : "";
  if (!m.day) return m.campus?.toUpperCase() === "ONLINE" ? "Online (async)" : "No regular meeting time";
  return `${DAY_LABELS[m.day] ?? m.day} ${formatMilitaryTime(m.start)}–${formatMilitaryTime(m.end)}${campus}`;
}

// Exported for RegisterPage, which shows the same meeting-time summary on
// the page reached from tapping a notification or "Open WebReg" -- someone
// shouldn't have to remember what a bare index number means once they're
// staring at the quick-add box.
export function meetingSummary(section: SectionWithCourse): string {
  if (section.meeting_times.length === 0) return "No regular meeting time";
  return section.meeting_times.map(meetingLabel).join(", ");
}

// Credits were already ingested onto Course (see types/db.ts) and used
// internally by scheduleOcr.ts to recognize where a course-code block ends
// in a screenshot, but never actually shown anywhere. Rutgers has
// fractional/variable-credit courses (1.5, 0.5, etc.), so this keeps
// whatever precision the catalog gives rather than rounding. Exported for
// the same reason meetingSummary is -- RegisterPage and CourseDetailPage
// show the same course info and shouldn't format it differently.
export function creditsLabel(credits: number | null): string | null {
  if (credits == null) return null;
  return `${credits} credit${credits === 1 ? "" : "s"}`;
}

type Meeting = SectionWithCourse["meeting_times"][number];
function meetingLines(meetings: Meeting[]) {
  const groups = new Map<string, { days: string[]; time: string; campus: string }>();
  for (const m of meetings) {
    const start = formatMilitaryTime(m.start), end = formatMilitaryTime(m.end);
    const time = start && end ? `${start} – ${end}` : !m.day && m.campus === "ONLINE" ? "Asynchronous" : "Time TBA";
    const campus = m.campus === "ONLINE" ? "Online" : m.campus || "";
    const key = [time, campus, m.building, m.room].join("|");
    const group = groups.get(key) ?? { days: [], time, campus };
    const day = m.day ? DAY_LABELS[m.day] ?? m.day : "";
    if (day && !group.days.includes(day)) group.days.push(day);
    groups.set(key, group);
  }
  if (!groups.size) return [{ days: "", time: "No regular meeting time", campus: "" }];
  return Array.from(groups.values(), g => ({ ...g, days: g.days.join(" / ") }));
}

export function SectionRow({
  section,
  onClick,
  onToggleWatch,
  isWatched,
  justOpened,
  termName,
  checkingSeats = false,
}: {
  section: SectionWithCourse;
  onClick?: () => void;
  onToggleWatch?: () => void | Promise<void>;
  termName?: string;
  isWatched?: boolean;
  // True for one render right after this section flips closed -> open on
  // Watches -- plays a highlight animation for the moment the app exists
  // for. See WatchesPage.tsx's refresh().
  justOpened?: boolean;
  checkingSeats?: boolean;
}) {
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const open = useVerifiedOpen(section);
  const credits = creditsLabel(section.courses.credits);
  const webRegUrl = buildWebRegUrl(section.index_number, { year: section.term_year, code: section.term_code });

  return (
    <div
      className={`section-row ${open === true ? "section-row-open" : open === false ? "section-row-closed" : ""} ${justOpened ? "just-opened" : ""}`}
      onClick={onClick}
    >
      <div className="section-row-header">
        <div>
          <p className="section-code">
            {section.courses.subject_code}:{section.courses.course_number} · Section {section.section_number}{termName && ` · ${termName}`}
          </p>
          {onClick ? <button className="section-title section-title-link" aria-label={`View ${section.courses.title}, section ${section.section_number}`}>{section.courses.title}</button>
            : <p className="section-title">{section.courses.title}</p>}
        </div>
        <span className={`pill section-status ${open === null ? checkingSeats ? "pill-checking" : "pill-unknown" : open ? "pill-open" : "pill-closed"}`}>
          {open === null ? checkingSeats ? "CHECKING" : "UNVERIFIED" : open ? "OPEN" : "CLOSED"}
        </span>
      </div>
      <div className="section-facts">
        <span>Index {section.index_number}</span>
        {credits && <span>{credits}</span>}
        <GradeBadge section={section} />
      </div>
      <p className="meta section-seat-check">
        {open !== null && section.availabilityCheckedAt
          ? `Seats checked ${new Date(section.availabilityCheckedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`
          : checkingSeats ? "Checking live seats with Rutgers…" : "Seat availability could not be verified"}
      </p>
      <div className="section-professors">
      {section.instructors.length === 0 ? (
        <div className="section-professor">
          <span className="meta-icon">
            <PersonIcon />
          </span>
          <span className="section-professor-name">
            Staff
          </span>
        </div>
      ) : (
        section.instructors.map((name, i) => (
          <div key={`${name}-${i}`} className="section-professor">
            <span className="meta-icon">
              <PersonIcon />
            </span>
            <RatingBadge unavailable={section.ratingsUnavailable} name={name} rating={section.professorRatings?.[i] ?? null} />
          </div>
        ))
      )}
      </div>
      <div className="section-meetings">
        <span className="meta-icon">
          <ClockIcon />
        </span>
        <div className="meeting-lines">{meetingLines(section.meeting_times).map(({ days, time, campus }, i) =>
          <div key={i}>{days && <strong>{days}</strong>}<span>{time}</span>{campus && <small>{campus}</small>}</div>)}</div>
      </div>
      {(onToggleWatch || open) && (
        <div className="section-footer">
          {onToggleWatch && (
            <button
              className={`watch-btn ${isWatched ? "active" : ""}`}
              disabled={saving}
              aria-pressed={!!isWatched}
              onClick={async (e) => {
                e.stopPropagation();
                if (busy.current) return;
                busy.current = true;
                setSaving(true);
                try { await onToggleWatch(); }
                catch { showToast("Couldn’t update your snipe. Check your connection and retry."); }
                finally { busy.current = false; setSaving(false); }
              }}
            >
              {saving ? "Saving…" : isWatched ? "✓ Sniped" : "Notify me"}
            </button>
          )}
          {open && webRegUrl && (
            <a className="btn section-register" href={webRegUrl} target="_blank" rel="noopener noreferrer"
              onClick={e => { e.stopPropagation(); haptic("tap"); }}>
              Open in WebReg →
            </a>
          )}
        </div>
      )}
    </div>
  );
}
