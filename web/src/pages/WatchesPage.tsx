import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { getWatchedSections, type WatchedSection } from "../lib/courses";
import { useSeatRefresh } from "../lib/useSeatRefresh";
import { Sheet } from "../components/Sheet";
import { groupSnipes } from "../lib/snipeGroups";
import { removeMatchingWatches, addWatch, removeWatch, onWatchChange } from "../lib/watches";
import { termLabel } from "../lib/term";
import { SectionRow } from "../components/SectionRow";
import { EmptyState } from "../components/EmptyState";
import { PullToRefreshIndicator } from "../components/PullToRefreshIndicator";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { usePullToRefresh } from "../lib/usePullToRefresh";
import { setOpenSnipeCount } from "../lib/watchStatus";
import { PageHeader } from "../components/PageHeader";
import { filterSnipes, indexSnipes, verifiedSnipes, watchTerm, type SnipeSort, type SnipeStatus } from "../lib/snipeList";
import { usePushStatus } from "../lib/usePushStatus";
import "./snipes.css";
import { lazy, Suspense } from "react";
import type { SectionWithCourse } from "../types/db";
const PlanSheet = lazy(() => import("../components/PlanSheet"));

function watchLabel({ watch, section }: WatchedSection): string {
  return section
    ? `${section.courses.subject_code}:${section.courses.course_number} sec ${section.section_number}`
    : `index ${watch.index_number}`;
}

async function stopSniping(w: WatchedSection) {
  const { watch } = w;
  await removeWatch(watch.id);
  haptic("tap");
  showToast(`Stopped sniping ${watchLabel(w)}`, "default", {
    label: "Undo",
    onClick: async () => {
      await addWatch(watchTerm(w), watch.index_number, watch.last_status);
      haptic("confirm");
    },
  });
}

function MissingSection({ row }: { row: WatchedSection }) {
  const [busy, setBusy] = useState(false);
  return <div className="card card-row missing-snipe">
    <div>
      <p className="meta">{termLabel(watchTerm(row))}</p>
      <strong>Index {row.watch.index_number}</strong>
      <p className="meta">Section details unavailable. This snipe is still saved.</p>
    </div>
    <button className="btn btn-danger btn-small" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await stopSniping(row); }
      catch { showToast("Couldn’t remove this snipe. Try again."); }
      finally { setBusy(false); }
    }}>{busy ? "Saving…" : "Stop sniping"}</button>
  </div>;
}

const filters = [["all", "All"], ["open", "Open"], ["closed", "Closed"], ["unknown", "Unverified"]] as const;

// Pull gestures, refresh controls and notification updates shouldn't re-render
// every course card. The section objects change with each fresh seat read.
const SnipeCard = memo(function SnipeCard({ row, opened }: { row: WatchedSection; opened: boolean }) {
  const navigate = useNavigate();
  const { section, watch } = row;
  if (!section) return <MissingSection row={row} />;
  return <SectionRow section={section} isWatched termName={termLabel(watchTerm(row))}
    justOpened={opened} onToggleWatch={() => stopSniping(row)}
    onClick={() => navigate(`/course/${section.course_id}?year=${watch.term_year}&code=${watch.term_code}`)} />;
});

export function WatchesPage() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const active = pathname === "/watches";
  const [grouped, setGrouped] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<WatchedSection[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [watched, setWatched] = useState<WatchedSection[]>([]);
  const [planning,setPlanning] = useState<SectionWithCourse[] | null>(null);
  useEffect(()=>{ if (!active) setPlanning(null); },[active]);
  const [query, setQuery] = useState("");
  const [semester, setSemester] = useState("");
  const [sort, setSort] = useState<SnipeSort>("recent");
  const [status, setStatus] = useState<SnipeStatus>("all");
  const sequence = useRef(0);
  const pending = useRef<{ request: Promise<WatchedSection[]>; started: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [initial, setInitial] = useState(true);
  const [error, setError] = useState(false);
  const [justOpenedIds, setJustOpenedIds] = useState<Set<string>>(new Set());
  const lastStatus = useRef(new Map<string, boolean>());
  const { status: pushStatus, failed: pushCheckFailed } = usePushStatus(active && watched.length > 0);

  useEffect(() => {
    if (active && new URLSearchParams(search).get("status") === "open") {
      setStatus("open");
      setGrouped(false);
      setQuery("");
      setSemester("");
      navigate("/watches", { replace: true });
    }
  }, [active, search, navigate]);

  const refresh = useCallback(async () => {
    const read = ++sequence.current;
    setLoading(true);
    try {
      // Join overlapping focus, resume and mount checks, but don't let a
      // hung read block a later retry.
      const now = Date.now();
      if (!pending.current || now - pending.current.started >= 1000) {
        pending.current = { request: getWatchedSections(), started: now };
      }
      const data = await pending.current.request;
      if (read !== sequence.current) return;
      const { rows } = verifiedSnipes(data, Date.now());
      const newlyOpened = rows.filter(w => lastStatus.current.get(w.watch.id) === false && w.section?.open === true);
      // Keep the last verified state through an intermittent availability failure.
      const known = new Map<string, boolean>();
      for (const { watch, section } of rows) {
        const value = section?.open ?? lastStatus.current.get(watch.id);
        if (value != null) known.set(watch.id, value);
      }
      lastStatus.current = known;
      setWatched(rows);
      if (rows.length === 0) {
        setQuery("");
        setSemester("");
        setStatus("all");
      }
      setError(false);
      if (newlyOpened.length > 0) {
        setJustOpenedIds(new Set(newlyOpened.map(w => w.watch.id)));
        haptic("success");
        showToast(newlyOpened.length === 1 ? `Seat open · ${watchLabel(newlyOpened[0])}` : `${newlyOpened.length} sniped sections just opened`, "success");
      }
    } catch {
      if (read !== sequence.current) return;
      setWatched(previous => verifiedSnipes(previous, Infinity).rows);
      setError(true);
    } finally {
      if (read === sequence.current) {
        pending.current = null;
        setInitial(false);
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = onWatchChange(() => {
      // An in-flight read started before the mutation is now stale.
      pending.current = null;
      void refresh();
    });
    return () => { sequence.current++; unsubscribe(); };
  }, [refresh]);
  useEffect(() => {
    if (justOpenedIds.size === 0) return;
    const timer = window.setTimeout(() => setJustOpenedIds(new Set()), 1600);
    return () => clearTimeout(timer);
  }, [justOpenedIds]);

  useSeatRefresh(refresh);
  const { pull, refreshing, threshold } = usePullToRefresh(refresh, active);

  // The badge stays live even while the list is hidden. Expiration is local
  // and incurs no extra requests, including when a network read hangs.
  useEffect(() => {
    const snapshot = verifiedSnipes(watched, Date.now());
    const { open, nextExpiry } = snapshot;
    setOpenSnipeCount(open);
    // The mobile OS can pause timers for longer than the validity window.
    // Apply already-expired statuses before waiting for the next network read.
    if (watched.some((row, i) => row !== snapshot.rows[i])) {
      setWatched(snapshot.rows);
      return;
    }
    if (!Number.isFinite(nextExpiry)) return;
    const expire = () => {
      if (Date.now() >= nextExpiry) setWatched(current => verifiedSnipes(current, Date.now()).rows);
    };
    const timer = window.setTimeout(expire, Math.max(0, nextExpiry - Date.now()) + 1);
    document.addEventListener("visibilitychange", expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [watched]);
  const index = useMemo(() => active ? indexSnipes(watched) : null, [watched, active]);
  useEffect(() => {
    if (index && semester && !index.semesters.has(semester)) setSemester("");
  }, [index, semester]);
  const input = useRef<HTMLInputElement>(null);
  if (!index) return null;
  const { counts, rows } = filterSnipes(index, query, semester, status, sort);
  const groups = grouped ? groupSnipes(rows) : [];
  const renderCard = (row: WatchedSection) =>
    <SnipeCard key={row.watch.id} row={row} opened={justOpenedIds.has(row.watch.id)} />;
  const canFilter = watched.length > 0;
  const showWarning = pushCheckFailed || (pushStatus && pushStatus !== "subscribed");
  return (
    <div className="snipes-page">
      <PullToRefreshIndicator pull={pull} refreshing={refreshing} threshold={threshold} />
      <PageHeader title="Your snipes" action={canFilter && (
        <button className="snipes-refresh" type="button" onClick={refresh} disabled={loading} aria-label="Refresh snipes">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 10a8 8 0 1 0-.6 6M20 4v6h-6" />
          </svg>
        </button>
      )} />
      {error && <p className="error-text" role="alert">Couldn’t refresh snipes. <button className="filter-reset" disabled={loading} onClick={refresh}>Retry</button></p>}
      {initial && !canFilter && <div aria-label="Loading snipes" role="status">
        <div className="skeleton-row" /><div className="skeleton-row" />
      </div>}
      {canFilter && <>
        <div className="snipe-filters" role="group" aria-label="Filter your snipes">
          {filters.map(([value, label]) => (value !== "unknown" || counts.unknown > 0 || status === "unknown") &&
            <button key={value} type="button" data-status={value} aria-pressed={status === value} onClick={() => setStatus(value)}>
              {label} <strong>{counts[value]}</strong>
            </button>)}
        </div>
        <div className="snipe-toolbar">
          <div className="search-field">
            <input ref={input} className="input search-input" value={query} onChange={e => setQuery(e.target.value)}
              placeholder="Course, professor or index" aria-label="Search your snipes" autoCapitalize="off" spellCheck={false} />
            {query && <button className="search-clear" aria-label="Clear search" onClick={() => { setQuery(""); input.current?.focus(); }}>×</button>}
          </div>
          {index.semesters.size > 1 && <select className="input" aria-label="Filter by semester" value={semester} onChange={e => setSemester(e.target.value)}>
            <option value="">All semesters</option>
            {Array.from(index.semesters, ([k, name]) => <option key={k} value={k}>{name}</option>)}
          </select>}
          <select className="input" aria-label="Sort snipes by" value={sort} onChange={e => setSort(e.target.value as SnipeSort)}>
            <option value="recent">Newest first</option>
            <option value="title">Course A–Z</option>
            <option value="rating">Highest rated</option>
          </select>
        </div>
        {showWarning && <Link className="snipes-alert-link" to="/settings">
          <span>{pushCheckFailed ? "Couldn’t check seat alerts" : pushStatus === "repair" ? "Reconnect seat alerts" : "Seat alerts are off on this device"}</span>
          <strong>Settings →</strong>
        </Link>}
        {rows.some(r=>r.section) && <button className="plan-link plan-launch" onClick={() =>
          setPlanning(rows.flatMap(r=>r.section ? [r.section] : []))}>Plan my week <span>From shown snipes →</span></button>}
        {planning && <Suspense fallback={<p role="status">Loading planner…</p>}>
          <PlanSheet rows={planning} close={()=>setPlanning(null)} />
        </Suspense>}
        <div className="snipe-layout">
          <strong>{grouped ? groups.length + (groups.length === 1 ? " course" : " courses") : rows.length + (rows.length === 1 ? " section" : " sections")}</strong>
          <div role="group" aria-label="Group snipes">
            <button aria-pressed={grouped} onClick={() => setGrouped(true)}>By course</button>
            <button aria-pressed={!grouped} onClick={() => setGrouped(false)}>List</button>
          </div>
        </div>
        <span className="snipes-announcement" role="status">{rows.length} of {watched.length} snipes shown</span>
        {!rows.length && <div className="snipes-empty">
          <p>{query || semester ? "No matching snipes." : status === "open" && counts.unknown ? "No confirmed openings. Some seats are unverified." :
            status === "open" ? "No open sections right now." : status === "closed" ? "No confirmed closed sections." : "All sections checked."}</p>
          <button className="btn btn-secondary" onClick={() => { setQuery(""); setStatus("all"); setSemester(""); }}>Show all snipes</button>
        </div>}
      </>}
      <div className="section-list">{!grouped ? rows.map(renderCard) : groups.map(({ key, rows: matches, first, open, unknown }) => {
        if (!first || matches.length === 1) return renderCard(matches[0]);
        const shown = expanded.has(key);
        return <section className="snipe-group" key={key}>
          <button className="group-heading" aria-expanded={shown} onClick={() => setExpanded(prior => {
            const next = new Set(prior);
            if (shown) next.delete(key); else next.add(key);
            return next;
          })}>
            <span><small>{first.courses.course_string ?? first.courses.subject_code} · {termLabel(watchTerm(matches[0]))}</small>
              <strong>{first.courses.title}</strong>
              <small>{matches.length <= 4 ? "Sections " + matches.map(m => m.section!.section_number).join(", ") : matches.length + " sections"}{unknown > 0 && " · " + unknown + " unverified"}</small>
            </span>
            <span className="group-count" data-state={open ? "open" : unknown ? "unknown" : "closed"}>
              {open ? open + " open" : unknown ? "Unverified" : "All closed"}
            </span>
            <span className="group-chevron" aria-hidden="true">⌄</span>
          </button>
          {shown && <>
            <div className="group-actions">
              <Link to={`/course/${first.course_id}?year=${first.term_year}&code=${first.term_code}#section-heading`}>View all sections →</Link>
              <button className="stop-group" onClick={() => setRemoving(matches)}>Stop these {matches.length} snipes</button>
            </div>
            <div className="section-list">{matches.map(renderCard)}</div>
          </>}
        </section>;
      })}</div>
      {removing && <Sheet title={"Remove " + removing.length + " snipes?"} busy={saving} onClose={() => setRemoving(null)}
        subtitle={removing[0].section!.courses.title + " · " + termLabel(watchTerm(removing[0]))}
        actions={<>
          <button className="btn btn-secondary" disabled={saving} onClick={() => setRemoving(null)}>Cancel</button>
          <button className="btn btn-danger" disabled={saving} onClick={async () => {
            setSaving(true);
            try {
              await removeMatchingWatches(removing.map(r => r.watch));
              showToast("Stopped sniping the selected sections.");
            } catch { showToast("Couldn’t finish removing snipes. Check the list and retry."); }
            finally { setSaving(false); setRemoving(null); }
          }}>{saving ? "Removing…" : "Remove snipes"}</button>
        </>}>
        <p className="sheet-hint">You’ll stop receiving alerts for these sections only.</p>
        <div className="stop-list">{removing.map(row => <span key={row.watch.id}>Sec {row.section!.section_number} · {row.watch.index_number}</span>)}</div>
      </Sheet>}
      {!error && !initial && !canFilter && <div className="snipes-empty">
        <EmptyState icon="target">No snipes yet. Tap “Notify me” on a section to track it here.</EmptyState>
        <Link className="btn" to="/">Find a class</Link>
      </div>}
    </div>
  );
}
