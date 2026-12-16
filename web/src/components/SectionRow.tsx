import { PreviewContext } from "../lib/preview";
import { useContext, useRef, useState } from "react";
import { showToast } from "../lib/toast";
import { useVerifiedOpen } from "../lib/useVerifiedOpen";
import type { SectionWithCourse } from "../types/db";
import { RatingBadge } from "./RatingBadge";
import { CalendarIcon, ClockIcon, PersonIcon } from "./icons";
import { creditsLabel, meetingLines } from "../lib/meetingDisplay";
import { haptic } from "../lib/haptics";
import { buildWebRegUrl } from "../lib/webReg";
import { GradeBadge } from "./GradeBadge";

export { creditsLabel } from "../lib/meetingDisplay";

export function SectionRow({
  section,
  onClick,
  onToggleWatch,
  isWatched,
  justOpened,
  termName,
  checkingSeats = false,
  travelBuffer,
}: {
  section: SectionWithCourse;
  onClick?: () => void;
  onToggleWatch?: () => void | Promise<void>;
  termName?: string;
  // Unknown until the first watch list arrives. Reserve the button space.
  isWatched?: boolean;
  // True for one render right after this section flips closed -> open on
  // Watches -- plays a highlight animation for the moment the app exists
  // for. See WatchesPage.tsx's refresh().
  justOpened?: boolean;
  checkingSeats?: boolean;
  travelBuffer?: number;
}) {
  const preview = useContext(PreviewContext);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const watchLabel = isWatched === undefined ? "Checking snipes…" : isWatched ? "✓ Sniped" : "Notify me";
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
          {onClick ? <button className="section-title section-title-link"
            onPointerDown={() => { void import("../pages/CourseDetailPage").catch(() => {}); }} aria-label={`View ${section.courses.title}, section ${section.section_number}`}>{section.courses.title}</button>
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
      {open === null && (
        <p className="meta section-seat-check">
          {checkingSeats ? "Checking live seats with Rutgers…" : "Seat availability could not be verified"}
        </p>
      )}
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
        <button type="button" className="preview-week" aria-label={"Preview schedule for " + section.courses.title + " section " + section.section_number}
          onClick={e => { e.stopPropagation(); preview({ section, buffer: travelBuffer }); }}>
          <CalendarIcon />Preview
        </button>
      </div>
      {(onToggleWatch || open) && (
        <div className="section-footer">
          {onToggleWatch && (
            <button
              className={`watch-btn ${isWatched ? "active" : ""}`}
              disabled={saving || isWatched === undefined}
              aria-pressed={isWatched}
              aria-label={`${watchLabel} · ${section.courses.title}, section ${section.section_number}, index ${section.index_number}`}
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
              {saving ? "Saving…" : watchLabel}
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
