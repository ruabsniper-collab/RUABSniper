import { useEffect, useState } from "react";
import type { SectionWithCourse } from "../types/db";
import { termLabel, type Term } from "../lib/term";
import { supabase } from "../lib/supabase";

type Stats = { index_number: string; openings: number; completed: number; median_ms: number | null };

function duration(ms: number) {
  if (ms < 1000) return "<1 sec";
  if (ms < 60_000) return Math.round(ms / 1000) + " sec";
  if (ms < 3_600_000) return Math.round(ms / 60_000) + " min";
  return (ms / 3_600_000).toFixed(1) + " hr";
}

export function SeatHistory({ sections, term }: { sections: SectionWithCourse[]; term: Term }) {
  const [expanded, setExpanded] = useState(false);
  const [attempt, retry] = useState(0);
  const [stats, setStats] = useState<Map<string, Stats> | null>(null);
  const [failed, setFailed] = useState(false);
  const indexes = [...new Set(sections.map(s => s.index_number))].sort().join(",");
  useEffect(() => {
    if (!expanded || !indexes) return;
    const controller = new AbortController();
    setFailed(false);
    setStats(null);
    async function load() {
      const ids = indexes.split(",");
      const result = new Map<string, Stats>();
      for (let i=0; i<ids.length; i+=250) {
        const { data, error } = await supabase.rpc("seat_history", {
          p_year: term.year, p_term: term.code, p_indexes: ids.slice(i, i+250),
        }).abortSignal(typeof AbortSignal.any === "function"
          ? AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) : controller.signal);
        if (error || !Array.isArray(data)) throw new Error();
        for (const row of data) result.set(row.index_number, row);
      }
      if (!controller.signal.aborted) setStats(result);
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [expanded, indexes, attempt, term.year, term.code]);

  return <details className="seat-history" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>Seat openings <span>{termLabel(term)}</span></summary>
    {expanded && (failed ? <p className="hint">History unavailable. <button className="filter-reset" onClick={() => retry(n => n+1)}>Retry</button></p> :
      !stats ? <div role="status" aria-label="Loading openings" className="skeleton-row" /> :
      !stats.size ? <p className="hint">No saved history for these sections yet. Seats may have opened before tracking began or while it was offline.</p> :
      <div className="seat-stats">
        {sections.map(section => {
          const row = stats.get(section.index_number);
          if (!row) return null;
          return <div className="seat-stat" key={section.id}>
            <div><strong>Section {section.section_number}</strong><small>Index {section.index_number}</small></div>
            <div><strong>{row.openings} {row.openings === 1 ? "opening" : "openings"}</strong>
              <small>{row.median_ms == null ? "No duration yet" :
                (row.completed === 1 ? "Open for " : "Median ") + duration(row.median_ms) +
                (row.completed < row.openings ? " ("+row.completed+" timed)" : "")}</small></div>
          </div>;
        })}
        <p className="hint">Only openings RUAB observed in the past 30 days are shown. Coverage may be partial. Durations require both an opening and a close.</p>
      </div>)}
  </details>;
}
