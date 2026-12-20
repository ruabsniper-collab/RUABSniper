import { useEffect, useState } from "react";
import { useVerifiedOpen } from "../lib/useVerifiedOpen";
import { Link, useSearchParams } from "react-router-dom";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { getAvailability } from "../lib/availability";
import { buildWebRegUrl } from "../lib/webReg";
import { meetingLines } from "../lib/meetingDisplay";
import { creditsLabel } from "../lib/meetingDisplay";
import { RatingBadge } from "../components/RatingBadge";
import type { SectionWithCourse } from "../types/db";
import type { Term } from "../lib/term";
import { termLabel } from "../lib/term";
import { PageHeader } from "../components/PageHeader";

// Notification taps keep the exact-section page; Rutgers' registration URL
// prefills the index without waiting for clipboard permissions or section data.
export function RegisterPage() {
  const [attempt, setAttempt] = useState(0);
  const [searchParams] = useSearchParams();
  const indexNumber = searchParams.get("index") ?? "";
  const label = searchParams.get("label") ?? "";
  // Current notification URLs carry the exact term. Older notifications
  // resolve their section first so we can use its actual semester.
  const yearParam = searchParams.get("year");
  const codeParam = searchParams.get("code");
  // Preserve copied=1 for older notification/app links. Copying remains an
  // optional fallback rather than part of the normal registration action.
  const [copied, setCopied] = useState(searchParams.get("copied") === "1");
  const [section, setSection] = useState<SectionWithCourse | null>(null);
  const open = useVerifiedOpen(section);
  const [loading, setLoading] = useState(true);

  // Single place the "Copied!" -> "Copy index" reset happens, regardless of
  // whether `copied` became true from arriving pre-copied above or from
  // tapping the button below.
  useEffect(() => {
    if (!copied) return;
    const handle = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(handle);
  }, [copied]);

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
    setCopied(searchParams.get("copied") === "1");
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
  }, [indexNumber, yearParam, codeParam, searchParams, attempt]);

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

  async function copyIndex() {
    try {
      await navigator.clipboard.writeText(indexNumber);
      setCopied(true);
      haptic("tap");
    } catch {
      // Clipboard access can fail (permissions, insecure context, an
      // unfocused document) -- the index is right there on screen either
      // way, so this isn't fatal, but a silent no-op on a tap is worse
      // than saying so.
      showToast("Couldn't copy — the index is above");
    }
  }

  const requestedTerm = yearParam && codeParam ? { year: Number(yearParam), code: Number(codeParam) } : null;
  const webRegUrl = buildWebRegUrl(indexNumber, requestedTerm) ??
    buildWebRegUrl(indexNumber, section ? { year: section.term_year, code: section.term_code } : null);

  return (
    <div className="register-page">
      <Link className="back-link" to="/watches">← Your snipes</Link>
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
      <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
        {webRegUrl ? <a className="btn" style={{ minHeight: 52, fontSize: 16 }} href={webRegUrl} target="_blank" rel="noopener noreferrer" onClick={() => haptic("tap")}>
          Open in WebReg →
        </a> : <button className="btn" style={{ minHeight: 52, fontSize: 16 }} disabled>
          {loading ? "Loading registration link…" : "Registration link unavailable"}
        </button>}
        {webRegUrl && <button className="plan-link" onClick={async () => {
          try {
            await navigator.clipboard.writeText(webRegUrl);
            showToast("WebReg link copied. Paste it in your browser.", "success");
          } catch { showToast("Press and hold Open in WebReg to copy its link."); }
        }}>Copy WebReg link</button>}
        <button className="btn btn-secondary" onClick={copyIndex} disabled={!/^\d{1,6}$/.test(indexNumber)}>
          {copied ? "Copied!" : "Copy index only"}
        </button>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        {webRegUrl ? "The index is filled in automatically. Sign in to Rutgers if asked, then click Register." : "Copy the index above if the registration link is unavailable."}
      </p>
      {open === false && <p className="hint">Rutgers currently reports this section closed. Availability can change again.</p>}
      </div>

      {loading && <div className="skeleton-row" style={{ marginTop: 12, height: 120 }} />}

      {!loading && section && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="section-row-header">
            <span className="section-title">
              {section.courses.subject_code}:{section.courses.course_number} — {section.courses.title}
            </span>
          </div>
          <p className="meta">
            Section {section.section_number}
            {creditsLabel(section.courses.credits) && ` · ${creditsLabel(section.courses.credits)}`}
          </p>
          {section.instructors.length === 0 ? (
            <p className="meta">Staff</p>
          ) : (
            section.instructors.map((name, i) => (
              <div key={i} className="section-professor">
                <RatingBadge name={name} unavailable={section.ratingsUnavailable} rating={section.professorRatings?.[i] ?? null} />
              </div>
            ))
          )}
          <div className="meeting-lines">
            {meetingLines(section.meeting_times).map(({days, time, campus}, i) =>
              <div key={i}>{days && <strong>{days}</strong>}<span>{time}</span>{campus && <small>{campus}</small>}</div>)}
          </div>
        </div>
      )}

      {!loading && !section && (
        <p className="hint" style={{ marginTop: 12 }}>
          {indexNumber ? <>Couldn’t load section details. <button type="button" className="filter-reset" onClick={() => setAttempt(n => n + 1)}>Retry</button></> : "This link is missing a section index."}
        </p>
      )}

    </div>
  );
}
