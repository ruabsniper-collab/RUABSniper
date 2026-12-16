import { useMemo, useState } from "react";
import type { SectionWithCourse } from "../types/db";
import { termLabel, type Term } from "../lib/term";
import type { AvailabilityFilter } from "../lib/availability";
import { groupByCourse, newMatches } from "../lib/snipeGroups";
import { addMatchingWatches } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { showToast } from "../lib/toast";
import { haptic } from "../lib/haptics";
import { DAY_LABELS, formatMilitaryTime } from "../lib/time";
import { Sheet } from "./Sheet";

export function BulkSnipes({ sections, existing, term, availability = "all", firstWatch, refresh, disabled }: {
  sections: SectionWithCourse[]; existing: ReadonlyMap<string, string>; term: Term;
  availability?: AvailabilityFilter; firstWatch: boolean; refresh: () => Promise<void>; disabled: boolean;
}) {
  const matches = useMemo(() => newMatches(sections, existing, term), [sections, existing, term.year, term.code]);
  // Keep the exact selection visible even if a periodic refresh reorders results.
  const [review, setReview] = useState<SectionWithCourse[] | null>(null);
  const groups = useMemo(() => groupByCourse(review ?? [], row => row), [review]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(20);
  const [busy, setBusy] = useState(false);
  function choose(rows: SectionWithCourse[], include: boolean) {
    setSelected(prev => {
      const next = new Set(prev);
      for (const row of rows) {
        if (include) next.add(row.index_number);
        else next.delete(row.index_number);
      }
      return next;
    });
  }
  async function save() {
    if (busy || !selected.size) return;
    setBusy(true);
    try {
      const { added, skipped } = await addMatchingWatches(term, [...selected], availability);
      if (added.length) {
        haptic("confirm");
        void maybePromptAfterAddingWatch(firstWatch).catch(() => showToast("Check notification permissions in Settings."));
      }
      const message = added.length ? "Added " + added.length + (added.length === 1 ? " snipe" : " snipes") : "No new snipes";
      showToast(message + (skipped ? " · " + skipped + " changed availability" : ""), added.length ? "success" : "default");
    } catch {
      showToast("Couldn’t finish. Check saved snipes and retry the remaining sections.");
    } finally {
      setReview(null);
      setBusy(false);
      await refresh();
    }
  }
  if (!review && (sections.length < 2 || !matches.length)) return null;
  return <>
    <button type="button" className="bulk-launch" disabled={disabled} onClick={() => {
      setReview(matches);
      setLimit(20); setExpanded(new Set());
      setSelected(new Set());
    }}>
      <span>Choose sections to snipe</span><strong>{matches.length.toLocaleString()} left</strong>
      <span aria-hidden="true">›</span>
    </button>
    {review && <Sheet title="Choose sections" subtitle={termLabel(term) + " · Already sniped sections hidden"}
      onClose={() => setReview(null)} busy={busy} actions={
        <button className="btn" disabled={busy || !selected.size} onClick={save}>
          {busy ? "Saving…" : selected.size ? "Snipe " + selected.size + (selected.size === 1 ? " section" : " sections") : "Select a section"}
        </button>}>
      {availability !== "all" && <p className="sheet-hint">Only sections still {availability} when you save will be added.</p>}
      {groups.length > 1 && <div className="batch-options">
        <strong>{groups.length} courses</strong>
        {selected.size > 0 ? <button className="filter-reset" disabled={busy} onClick={() => setSelected(new Set())}>Clear selection</button>
          : <button className="filter-reset" disabled={busy} onClick={() => choose(review,true)}>Select all {review.length} sections</button>}
      </div>}
      {groups.slice(0, limit).map(({ first, key, rows }) => {
        const count = rows.filter(s => selected.has(s.index_number)).length;
        const all = count === rows.length;
        const single = groups.length === 1;
        const list = (single || expanded.has(key)) && <div className="pick-list">{rows.map(s => {
          const meetings = s.meeting_times.map(m => [
            DAY_LABELS[m.day ?? ""], m.start && formatMilitaryTime(m.start) + (m.end ? "–" + formatMilitaryTime(m.end) : ""), m.campus
          ].filter(Boolean).join(" ")).filter(Boolean);
          return <label key={s.index_number} className="pick-row">
            <input type="checkbox" checked={selected.has(s.index_number)} disabled={busy}
              onChange={e => choose([s], e.target.checked)} />
            <span><b>Section {s.section_number}</b> · {s.index_number}
              <small>{s.instructors.join(", ") || "Instructor TBA"}</small>
              {meetings.length ? meetings.map((m,i) => <small key={i}>{m}</small>) : <small>Time TBA</small>}
            </span>
            <span className="pick-status" data-state={s.open == null ? "unknown" : s.open ? "open" : "closed"}>
              {s.open == null ? "Unverified" : s.open ? "Open" : "Closed"}
            </span>
          </label>;
        })}</div>;
        const heading = <span>{first!.courses.title}<small>{first!.courses.course_string ?? first!.courses.subject_code} · {count ? count + " of " : ""}{rows.length} {count ? "selected" : rows.length === 1 ? "section" : "sections"}</small></span>;
        return <div key={key} className="pick-course">
          <div className="pick-head">
            {single ? heading : <button className="pick-toggle" aria-expanded={expanded.has(key)} onClick={() => setExpanded(prev => {
              const next = new Set(prev);
              if (next.has(key)) next.delete(key); else next.add(key);
              return next;
            })}>{heading}<span aria-hidden="true">{expanded.has(key) ? "−" : "+"}</span></button>}
            <button className="filter-reset" disabled={busy} aria-label={(all ? "Clear " : "Select ") + first!.courses.title}
              onClick={() => choose(rows,!all)}>{all ? "Clear" : rows.length === 1 ? "Select" : "Select all " + rows.length}</button>
          </div>
          {list}
        </div>;
      })}
      {limit < groups.length && <button className="btn btn-secondary" onClick={() => setLimit(n => n + 20)}>Show more courses</button>}
    </Sheet>}
  </>;
}
