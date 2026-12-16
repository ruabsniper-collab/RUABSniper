import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import type { Term } from "../lib/term";
import type { SectionWithCourse } from "../types/db";

type Stat = {
  index_number: string; days: number; openings: number; completed: number;
  last_ms: number; median_ms: number | null; mean_ms: number | null; peak_hour: number | null;
};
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
          const {data,error} = await supabase.rpc("seat_history_window", {
            p_year:term.year,p_term:term.code,p_indexes:ids.slice(i,i+250),
          }).abortSignal(controller.signal);
          if (error?.code === "PGRST202") retryAfter = Date.now() + 300000;
          if (error || !Array.isArray(data)) throw new Error();
          rows.push(...data);
        }
        if (controller.signal.aborted || rows.some(r=>![7,14,21,30].includes(r.days) ||
            r.days!==rows[0].days || !(r.openings>0) || !Number.isFinite(r.last_ms))) throw new Error();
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
  const stats = new Map(result.rows.map(row=>[row.index_number,row]));
  return <details className="seat-history">
    <summary>Seat openings <span>Last {result.rows[0].days} days</span></summary>
    <div className="seat-stats">
      {sections.map(section=>{
        const row=stats.get(section.index_number);
        if (!row) return null;
        return <div className="seat-stat" key={section.id}>
          <div><strong>Section {section.section_number}</strong><small>Index {section.index_number}</small></div>
          <div><strong>{row.openings} {row.openings===1?"opening":"openings"}</strong>
            <small>Last {eastern.format(row.last_ms)} ET</small>
            {row.completed>0 && row.median_ms!=null && row.mean_ms!=null &&
              <small>{row.completed===1?"Open for "+duration(row.median_ms):
                "Median "+duration(row.median_ms)+" · Avg "+duration(row.mean_ms)} ({row.completed} timed)</small>}
            {row.peak_hour!=null && <small>Most often {hour(row.peak_hour)}–{hour(row.peak_hour+1)} ET</small>}
          </div>
        </div>;
      })}
    </div>
    <p className="hint">Only observed openings are shown. Brief openings and gaps in tracking can affect counts.</p>
  </details>;
}
