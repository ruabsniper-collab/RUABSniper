import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { getWatchedSections, type WatchedSection } from "../lib/courses";
import { useSeatRefresh } from "../lib/useSeatRefresh";
import { addWatch, removeWatch, onWatchChange } from "../lib/watches";
import { termLabel } from "../lib/term";
import { SectionRow } from "../components/SectionRow";
import { EmptyState } from "../components/EmptyState";
import { PullToRefreshIndicator } from "../components/PullToRefreshIndicator";
import { haptic } from "../lib/haptics";
import { showToast } from "../lib/toast";
import { usePullToRefresh } from "../lib/usePullToRefresh";
import { setOpenSnipeCount } from "../lib/watchStatus";
import { PageHeader } from "../components/PageHeader";



function watchLabel({ watch, section }: WatchedSection): string {
  return section
    ? `${section.courses.subject_code}:${section.courses.course_number} sec ${section.section_number}`
    : `index ${watch.index_number}`;
}

export function WatchesPage() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [watched, setWatched] = useState<WatchedSection[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | "open" | "closed">("all");
  const sequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [justOpenedIds, setJustOpenedIds] = useState<Set<string>>(new Set());

  // Last-seen open/closed per watch id, so refresh() can tell a genuine
  // closed -> open flip apart from "this is just the first load" (which
  // starts with nothing in the map, so nothing is flagged as "just
  // opened") and apart from an already-open watch staying open.
  const lastStatus = useRef<Map<string, boolean>>(new Map());

  const refresh = useCallback(async (isFirstLoad = false) => {
    const read = ++sequence.current;
    if (isFirstLoad) setLoading(true);
    setError(null);
    try {
      const data = await getWatchedSections();
      if (read !== sequence.current) return;
      const newlyOpened = data.filter((w) => lastStatus.current.get(w.watch.id) === false && w.section?.open === true);
      lastStatus.current = new Map(data.filter((w) => w.section?.open != null).map((w) => [w.watch.id, w.section!.open === true]));
      setWatched(data);
      // Published for BottomNav's badge dot (lib/watchStatus.ts) -- this
      // runs on every poll tick regardless of which tab is active, so the
      // dot stays live even from Search/My Schedule/Settings.
      setOpenSnipeCount(data.filter((w) => w.section?.open === true).length);

      if (newlyOpened.length > 0) {
        setJustOpenedIds(new Set(newlyOpened.map((w) => w.watch.id)));
        haptic("success");
        for (const w of newlyOpened) showToast(`🎉 A seat opened — ${watchLabel(w)}`, "success");
        // The CSS animation plays once on mount and doesn't need to be
        // "turned off" visually, but clear the flag after it's had time to
        // finish so a later re-render (e.g. the next poll) doesn't replay it.
        setTimeout(() => setJustOpenedIds(new Set()), 1600);
      }
    } catch (e) {
      if (read !== sequence.current) return;
      setWatched(previous => previous.map(row => row.section
        ? { ...row, section: { ...row.section, open: null, availabilityCheckedAt: null } } : row));
      setOpenSnipeCount(0);
      setError(e instanceof Error ? e.message : "Couldn't load snipes");
    } finally {
      if (read === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh(true);
    const unsubscribe = onWatchChange(() => { void refresh(); });
    return () => { sequence.current++; unsubscribe(); };
  }, [refresh]);

  useSeatRefresh(refresh);
  const { pull, refreshing, threshold } = usePullToRefresh(() => refresh(false), pathname === "/watches");

  async function stopSniping(w: WatchedSection) {
    const { watch } = w;
    await removeWatch(watch.id);
    haptic("tap");
    showToast(`Stopped sniping ${watchLabel(w)}`, "default", {
      label: "Undo",
      onClick: async () => {
        // Re-adds it exactly as it was -- same term/index, and last_status
        // preserved so a currently-open watch doesn't come back "closed"
        // and misfire a false "it just opened!" on the next poll.
        await addWatch({ year: watch.term_year, code: watch.term_code }, watch.index_number, watch.last_status);
        haptic("confirm");
      },
    });
  }

  const searchTokens = query.toLowerCase().split(/[\s,:]+/).filter(Boolean);
  const shown = watched.filter(({ watch, section }) => {
    if (status !== "all" && section?.open !== (status === "open")) return false;
    if (!searchTokens.length) return true;
    const course = section?.courses;
    const text = [watch.index_number, termLabel({ year: watch.term_year, code: watch.term_code }),
      course?.title, course?.subject_code, course?.course_number, section?.section_number, ...(section?.instructors ?? [])].join(" ").toLowerCase();
    return searchTokens.every(token => text.includes(token));
  });
  const unknownCount = watched.filter(w => w.section?.open == null).length;
  const openCount = watched.filter((w) => w.section?.open === true).length;

  return (
    <div>
      <PullToRefreshIndicator pull={pull} refreshing={refreshing} threshold={threshold} />
      <PageHeader title="Your snipes" />
      {error && <p className="error-text">{error} <button className="filter-reset" onClick={() => refresh()}>Retry</button></p>}

      {loading && watched.length === 0 && (
        <div>
          <div className="skeleton-row" />
          <div className="skeleton-row" />
          <div className="skeleton-row" />
        </div>
      )}

      {!loading && watched.length > 0 && (
        <div className="stat-row">
          <div className="stat-card">
            <div className="stat-label">Watching</div>
            <div className="stat-value">{watched.length}</div>
          </div>
          <button
            className={`stat-card ${openCount > 0 ? "stat-card-clickable" : ""}`}
            disabled={openCount === 0}
            onClick={openCount > 0 ? () => navigate("/watches/open") : undefined}
          >
            <span className="stat-label">Open now {openCount > 0 && <span aria-hidden="true">↗</span>}</span>
            <span className={`stat-value ${openCount > 0 ? "green" : ""}`}>{openCount}</span>
          </button>
        </div>
      )}

      {watched.length > 0 && <div className="snipe-tools">
        <div className="search-field"><input className="input search-input" value={query} onChange={e => setQuery(e.target.value)}
          placeholder="Search your snipes" aria-label="Search your snipes" />
          {query && <button className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>×</button>}
        </div>
        <div className="section-status-options" role="group" aria-label="Filter your snipes">
          {(["all", "open", "closed"] as const).map(s => <button key={s} data-status={s} className={status === s ? "selected" : ""}
            aria-pressed={status === s} onClick={() => setStatus(s)}>{s === "all" ? "All" : s === "open" ? "Open" : "Closed"}</button>)}
        </div>
        <span className="meta" role="status">{shown.length} of {watched.length} snipes{unknownCount > 0 && ` · ${unknownCount} unverified`}</span>
      </div>}
      {watched.length > 0 && !shown.length && <button className="btn btn-secondary" onClick={() => { setQuery(""); setStatus("all"); }}>Clear filters</button>}
      <div className="section-list">{shown.map((w) => {
        const { watch, section } = w;
        return section ? (
          <SectionRow
            key={watch.id}
            section={section}
            isWatched
            termName={termLabel({ year: watch.term_year, code: watch.term_code })}
            justOpened={justOpenedIds.has(watch.id)}
            onToggleWatch={() => stopSniping(w)}
            onClick={() => navigate(`/course/${section.course_id}?year=${watch.term_year}&code=${watch.term_code}`)}
          />
        ) : (
          <div key={watch.id} className="card card-row">
            <div style={{ flex: 1 }}>
              <p className="meta">{termLabel({ year: watch.term_year, code: watch.term_code })}</p>
              <p style={{ fontWeight: 700, fontSize: 15 }}>Index {watch.index_number}</p>
              <p className="meta">Course details aren't cached yet — check back after the next catalog refresh.</p>
            </div>
            <button className="btn btn-danger btn-small" onClick={() => stopSniping(w)}>
              Stop sniping
            </button>
          </div>
        );
      })}</div>

      {!error && !loading && watched.length === 0 && (
        <EmptyState icon="target">
          Nothing sniped yet. Find a closed section in Search and tap "Notify me" to get a push the moment
          a seat opens.
        </EmptyState>
      )}
    </div>
  );
}
