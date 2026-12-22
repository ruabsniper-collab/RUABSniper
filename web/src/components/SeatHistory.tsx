import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Term } from "../lib/term";
import type { SectionWithCourse } from "../types/db";
import { ClockIcon } from "./icons";

type OpeningStat = {
  index_number: string; days: number; coverage_pct: number; openings: number; completed: number;
  last_ms: number; median_ms: number | null; mean_ms: number | null; peak_hour: number | null;
};
type Stat = OpeningStat | { index_number: null; days: 7; coverage_pct: number; openings: 0; last_ms: null };
const eastern = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York",
});
function duration(ms: number) {
  if (ms < 1000) return "<1 sec";
  if (ms < 60000) return Math.round(ms/1000)+" sec";
  if (ms < 3600000) return Math.round(ms/60000)+" min";
  return (ms/3600000).toFixed(1)+" hr";
}
const hour = (h: number) => (h%12 || 12)+(h%24<12 ? " AM" : " PM");
const cache = new Map<string, {at:number; rows:Stat[]}>();

let retryAfter = 0;

export function SeatHistory({sections, term}: {sections:SectionWithCourse[]; term:Term}) {
  const indexes = [...new Set(sections.filter(s=>s.term_year===term.year && s.term_code===term.code)
    .map(s=>s.index_number))].sort().join(",");
  const key = term.year+"-"+term.code+"/"+indexes;
  const [result,setResult] = useState<{key:string; rows:Stat[]}>();
  useEffect(()=>{
    if (!indexes) return;
    let request: AbortController | undefined;
    async function refresh() {
      if (document.hidden || request || Date.now() < retryAfter) return;
      const entry = cache.get(key);
      if (entry && Date.now()-entry.at < 300000) {
        setResult({key, rows:entry.rows});
        return;
      }
      const controller = new AbortController();
      request = controller;
      const timer = setTimeout(()=>controller.abort(),8000);
      try {
        const ids = indexes.split(",");
        const rows: Stat[] = [];
        for (let i=0;i<ids.length;i+=250) {
          const {data,error} = await supabase.rpc("seat_history_report", {
            p_year:term.year,p_term:term.code,p_indexes:ids.slice(i,i+250),
          }).abortSignal(controller.signal);
          if (error?.code === "PGRST202") retryAfter = Date.now() + 300000;
          if (error || !Array.isArray(data)) throw new Error();
          if (!data.length) {
            rows.length = 0;
            break;
          }
          rows.push(...data);
        }
        const firstOpening = rows.find(r => r.index_number !== null);
        if (controller.signal.aborted || rows.some(r => !Number.isFinite(r.coverage_pct) || r.coverage_pct <= 0 || r.coverage_pct > 100 ||
            (r.index_number === null ? r.days !== 7 || r.openings !== 0 :
              ![7, 14, 21, 30].includes(r.days) || r.days !== firstOpening?.days || !(r.openings > 0) || !Number.isFinite(r.last_ms)))) throw new Error();
        if (cache.size>=64) cache.delete(cache.keys().next().value!);
        cache.set(key,{at:Date.now(),rows});
        setResult({key,rows});
      } catch {
        if (request===controller) setResult(undefined);
      } finally {
        clearTimeout(timer);
        request=undefined;
      }
    }
    void refresh();
    const interval=setInterval(refresh,300000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{
      clearInterval(interval);
      document.removeEventListener("visibilitychange",refresh);
      request?.abort();
      request=undefined;
    };
  },[key,indexes,term.year,term.code]);
  if (result?.key!==key || !result.rows.length) return null;
  const observed = result.rows.filter((row): row is OpeningStat => row.index_number !== null);
  const stats = new Map(observed.map(row => [row.index_number, row]));
  const days = observed[0]?.days ?? 7;
  const total = [...stats.values()].reduce((sum, row) => sum + row.openings, 0);
  return <details className="seat-history">
    <summary>
      <span className="seat-history-icon" aria-hidden="true"><ClockIcon /></span>
      <span className="seat-history-title">{total.toLocaleString()} past seat {total === 1 ? "opening" : "openings"}</span>
      <span className="seat-history-window">Last {days} days</span>
      <span className="seat-history-chevron" aria-hidden="true" />
    </summary>
    {total === 0 ? <p className="seat-history-empty">No seat openings were recorded for these sections.</p> : <ul className="seat-stats">
      {sections.map(section=>{
        const row=stats.get(section.index_number);
        if (!row) return null;
        return <li className="seat-stat" key={section.id}>
          <div className="seat-stat-header">
            <div><strong>Section {section.section_number}</strong><small>Index {section.index_number}</small></div>
            <span className="seat-stat-count"><strong>{row.openings}</strong> {row.openings === 1 ? "opening" : "openings"}</span>
          </div>
          <dl className="seat-stat-facts">
            <div><dt>Last opened</dt><dd><time dateTime={new Date(row.last_ms).toISOString()}>{eastern.format(row.last_ms)} ET</time></dd></div>
            {row.completed > 0 && row.median_ms != null && row.mean_ms != null && (
              <div><dt>{row.completed === 1 ? "Time open" : "Time open · " + row.completed + " timed"}</dt>
                <dd>{row.completed === 1 ? duration(row.median_ms) : `${duration(row.median_ms)} median · ${duration(row.mean_ms)} avg`}</dd>
              </div>
            )}
            {row.peak_hour != null && <div><dt>Most common time</dt><dd>{hour(row.peak_hour)}–{hour(row.peak_hour + 1)} ET</dd></div>}
          </dl>
        </li>;
      })}
    </ul>}
  </details>;
}
