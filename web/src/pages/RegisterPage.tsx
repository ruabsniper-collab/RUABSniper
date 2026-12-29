import { sectionProfessors } from "../lib/sectionProfessors";
import { useEffect, useState } from "react";
import { useVerifiedOpen } from "../lib/useVerifiedOpen";
import { Link, useSearchParams } from "react-router-dom";
import { getAvailability } from "../lib/availability";
import { buildWebRegUrl } from "../lib/webReg";
import { WebRegLink } from "../components/WebRegLink";
import { meetingLines } from "../lib/meetingDisplay";
import { creditsLabel } from "../lib/meetingDisplay";
import { RatingBadge } from "../components/RatingBadge";
import { GradeBadge } from "../components/GradeBadge";
import { ChevronLeftIcon, ClockIcon } from "../components/icons";
import type { SectionWithCourse } from "../types/db";
import type { Term } from "../lib/term";
import { termLabel } from "../lib/term";
import { PageHeader } from "../components/PageHeader";

// Notification taps keep the exact-section page; Rutgers' registration URL
// prefills the index without waiting for section data.
export function RegisterPage() {
  const [attempt, setAttempt] = useState(0);
  const [searchParams] = useSearchParams();
  const indexNumber = searchParams.get("index") ?? "";
  const label = searchParams.get("label") ?? "";
  // Current notification URLs carry the exact term. Older notifications
  // resolve their section first so we can use its actual semester.
  const yearParam = searchParams.get("year");
  const codeParam = searchParams.get("code");
  const [section, setSection] = useState<SectionWithCourse | null>(null);
  const open = useVerifiedOpen(section);
  const [loading, setLoading] = useState(true);

  // This page is reached from a push notification tap as often as from an
  // in-app button (see sw.js's notificationclick + backend/lib/pollOnce.ts)
  // -- a fresh top-level load with nothing but the URL's own query params,
  // no in-memory section object to fall back on. Fetching by index is the
  // one path that works for both, so someone doesn't have to remember what
  // a bare index number means (professor, when, where) right when they're
  // about to act on it.
  useEffect(() => {
    let cancelled = false;
    if (!indexNumber) {
      setLoading(false);
      return;
    }
    setSection(null);
    setLoading(true);
    const term: Term | undefined = yearParam && codeParam ? { year: Number(yearParam), code: Number(codeParam) } : undefined;
    const loadSection = () => import("../lib/courses").then(({ getSectionByIndex }) => getSectionByIndex(indexNumber, term))
      .then((s) => {
        if (!cancelled) setSection(s);
      })
      .catch(() => {
        // Swallow -- the page still works with just the index number below,
        // this detail card is a bonus, not a requirement to register.
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    void loadSection();
    return () => {
      cancelled = true;
    };
  }, [indexNumber, yearParam, codeParam, attempt]);

  const sectionYear = section?.term_year;
  const sectionCode = section?.term_code;
  useEffect(() => {
    if (!sectionYear || sectionCode === undefined) return;
    const controller = new AbortController();
    let inFlight = false;
    const refresh = async () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        const live = await getAvailability({ year: sectionYear, code: sectionCode }, controller.signal);
        if (!controller.signal.aborted) setSection((current) => current?.index_number === indexNumber
          ? { ...current, open: live.openIndexes.has(indexNumber), availabilityCheckedAt: live.checkedAt } : current);
      } catch {
        if (!controller.signal.aborted) setSection((current) => current?.index_number === indexNumber
          ? { ...current, open: null, availabilityCheckedAt: null } : current);
      } finally { inFlight = false; }
    };
    const check = () => { void refresh(); };
    const interval = setInterval(check, 3_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      controller.abort();
      clearInterval(interval);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [indexNumber, sectionYear, sectionCode]);

  const requestedTerm = yearParam && codeParam ? { year: Number(yearParam), code: Number(codeParam) } : null;
  const webRegUrl = buildWebRegUrl(indexNumber, requestedTerm) ??
    buildWebRegUrl(indexNumber, section ? { year: section.term_year, code: section.term_code } : null);

  const professors = section ? sectionProfessors(section) : [];
  return (
    <div className="register-page">
      <Link className="back-link" to="/watches"><ChevronLeftIcon /> Your snipes</Link>
      <div className="register-hero">
      <PageHeader title="Register for this section" description={label || section?.courses.title || undefined} />
      <div className="index-bar">
        <div>
          <p className="index-number">Index {indexNumber || "—"}</p>
          {yearParam && codeParam && <p className="meta">{termLabel({ year: Number(yearParam), code: Number(codeParam) })}</p>}
        </div>
        <span className={`pill ${open === null ? "pill-unknown" : open ? "pill-open" : "pill-closed"}`}>
          {open === null ? loading ? "CHECKING" : "UNVERIFIED" : open ? "OPEN" : "CLOSED"}
        </span>
      </div>
      <div className="register-action">
        {webRegUrl ? <WebRegLink key={webRegUrl} url={webRegUrl}/> : <button className="btn webreg-cta-lg" disabled>
          {loading ? "Loading registration link…" : "Registration link unavailable"}
        </button>}
      </div>
      {open === false && <p className="hint">Rutgers currently reports this section closed. Availability can change again.</p>}
      </div>

      {loading && <div className="skeleton-row register-skeleton" />}

      {!loading && section && (
        <div className={`section-row register-detail ${open === true ? "section-row-open" : open === false ? "section-row-closed" : ""}`}>
          <div className="section-row-header">
            <p className="section-code">
              {section.courses.subject_code}:{section.courses.course_number} · Section {section.section_number} · {termLabel({ year: section.term_year, code: section.term_code })}
            </p>
            <p className="section-title">{section.courses.title}</p>
          </div>
          <div className="section-facts">
            <span className="section-identifiers">Index {section.index_number}{creditsLabel(section.courses.credits) && ` · ${creditsLabel(section.courses.credits)}`}</span>
          </div>
          <div className="section-score-grid">
            <GradeBadge section={section} />
            <div className="section-rmp-grid">
              {professors.length ? professors.map(({ name, rating }) => (
                <RatingBadge key={name} tile unavailable={section.ratingsUnavailable}
                  name={name} rating={rating} />
              )) : <span className="section-rmp-tile"><span className="section-score-label">Instructor</span><strong>Staff</strong></span>}
            </div>
          </div>
          <div className="section-meetings">
            <span className="meta-icon"><ClockIcon /></span>
            <div className="meeting-lines">
              {meetingLines(section.meeting_times).map(({ days, time, campus }, i) =>
                <div key={i}>
                  <span className="meeting-time">{days && <strong>{days}</strong>}<span>{time}</span></span>
                  {campus && <small>{campus}</small>}
                </div>)}
            </div>
          </div>
        </div>
      )}

      {!loading && !section && (
        <p className="hint register-fallback">
          {indexNumber ? <>Couldn’t load section details. <button type="button" className="filter-reset" onClick={() => setAttempt(n => n + 1)}>Retry</button></> : "This link is missing a section index."}
        </p>
      )}

    </div>
  );
}
