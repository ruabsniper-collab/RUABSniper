import { sectionProfessors } from "../lib/sectionProfessors";
import { PreviewContext } from "../lib/preview";
import { useContext, useRef, useState } from "react";
import { showToast } from "../lib/toast";
import { useVerifiedOpen } from "../lib/useVerifiedOpen";
import type { SectionWithCourse } from "../types/db";
import { RatingBadge } from "./RatingBadge";
import { Link, useNavigate } from "react-router-dom";
import { CalendarIcon, CheckIcon, ChevronRightIcon, ClockIcon } from "./icons";
import { creditsLabel, meetingLines } from "../lib/meetingDisplay";
import { WebRegLink } from "./WebRegLink";
import { buildWebRegUrl } from "../lib/webReg";
import { GradeBadge } from "./GradeBadge";
import { normalizeCampusName } from "../lib/campus";
import "./campusColors.css";

export { creditsLabel } from "../lib/meetingDisplay";

export function SectionRow({
  section,
  courseHref,
  fromSnipes = false,
  onToggleWatch,
  isWatched,
  justOpened,
  termName,
  checkingSeats = false,
  travelBuffer,
}: {
  section: SectionWithCourse;
  courseHref?: string;
  fromSnipes?: boolean;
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
  const navigate = useNavigate();
  const preview = useContext(PreviewContext);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const watchLabel = isWatched === undefined ? "Checking snipes…" : isWatched ? "Sniped" : "Notify me";
  const open = useVerifiedOpen(section);
  const credits = creditsLabel(section.courses.credits);
  const professors = sectionProfessors(section);
  const webRegUrl = buildWebRegUrl(section.index_number, { year: section.term_year, code: section.term_code });

  return (
    <div
      className={`section-row ${open === true ? "section-row-open" : open === false ? "section-row-closed" : ""} ${justOpened ? "just-opened" : ""}`}
      onClick={courseHref ? () => navigate(courseHref, { state: { fromSnipes } }) : undefined}
    >
      <div className="section-row-header">
        <p className="section-code">
          {section.courses.subject_code}:{section.courses.course_number} · Section {section.section_number}{termName && ` · ${termName}`}
        </p>
        <span className={`pill section-status ${open === null ? checkingSeats ? "pill-checking" : "pill-unknown" : open ? "pill-open" : "pill-closed"}`}>
          {open === null ? checkingSeats ? "CHECKING" : "UNVERIFIED" : open ? "OPEN" : "CLOSED"}
        </span>
        <p className="section-title">{section.courses.title}</p>
      </div>
      <div className="section-facts">
        <span className="section-identifiers">Index {section.index_number}{credits && ` · ${credits}`}</span>
        {courseHref && (
          <Link className="section-details-link" to={courseHref} state={{ fromSnipes }}
            aria-label={`Grades & sections for ${section.courses.title}, section ${section.section_number}`}
            onPointerDown={() => { void import("../pages/CourseDetailPage").catch(() => {}); }}
            onClick={event => event.stopPropagation()}>
            Grades &amp; sections <ChevronRightIcon />
          </Link>
        )}
      </div>
      {open === null && (
        <p className="meta section-seat-check">
          {checkingSeats ? "Checking live seats with Rutgers…" : "Seat availability could not be verified"}
        </p>
      )}
      <div className="section-score-grid">
        <GradeBadge section={section} fromSnipes={fromSnipes} />
        <div className="section-rmp-grid">
          {professors.length ? professors.map(({ name, rating }) => (
            <RatingBadge key={name} tile unavailable={section.ratingsUnavailable}
              name={name} rating={rating} />
          )) : <span className="section-rmp-tile"><span className="section-score-label">Instructor</span><strong>Staff</strong></span>}
        </div>
      </div>
      <div className="section-meetings">
        <span className="meta-icon">
          <ClockIcon />
        </span>
        <div className="meeting-lines">{meetingLines(section.meeting_times).map(({ days, time, campus }, i) =>
          <div key={i}>
            <span className="meeting-time">{days && <strong>{days}</strong>}<span>{time}</span></span>
            {campus && <small data-campus={normalizeCampusName(campus.split(" · ")[0])}>{campus}</small>}
          </div>)}</div>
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
              {saving ? "Saving…" : isWatched ? <><CheckIcon /> {watchLabel}</> : watchLabel}
            </button>
          )}
          {open && webRegUrl && <WebRegLink key={webRegUrl} url={webRegUrl} card/>}
        </div>
      )}
    </div>
  );
}

export function SectionPlaceholders({ label }: { label: string }) {
  return <div className="section-list section-placeholders" role="status" aria-label={label}>
    {[0, 1].map(id => <div key={id} className="skeleton-row" aria-hidden="true">
      <span /><span />
    </div>)}
  </div>;
}
