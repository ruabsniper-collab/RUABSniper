import { useMemo, useState } from "react";
import type { SectionWithCourse } from "../types/db";
import { termLabel, type Term } from "../lib/term";
import type { AvailabilityFilter } from "../lib/availability";
import { groupByCourse, newMatches } from "../lib/snipeGroups";
import { addMatchingWatches } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { showToast } from "../lib/toast";
import { haptic } from "../lib/haptics";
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
      setLimit(20);
      setSelected(new Set(matches.length > 100 ? [] : matches.map(s => s.index_number)));
    }}>
      <span>Snipe matching sections</span><strong>{matches.length.toLocaleString()} new</strong>
      <span aria-hidden="true">›</span>
    </button>
    {review && <Sheet title="Review snipes" subtitle={termLabel(term) + " · " + review.length + " new matches"}
      onClose={() => setReview(null)} busy={busy} actions={
        <button className="btn" disabled={busy || !selected.size} onClick={save}>
          {busy ? "Saving…" : selected.size ? "Snipe " + selected.size + (selected.size === 1 ? " section" : " sections") : "Select sections"}
        </button>}>
      <p className="sheet-hint">Already sniped sections are excluded. {availability === "all" ?
        "Open sections alert you the next time they reopen." : "Only sections still " + availability + " when you confirm will be added."}</p>
      <div className="batch-options"><strong aria-live="polite">{selected.size} selected</strong>
        <button className="filter-reset" disabled={busy} onClick={() => choose(review, selected.size !== review.length)}>
          {selected.size === review.length ? "Clear all" : "Select all " + review.length}
        </button>
      </div>
      {groups.slice(0, limit).map(({ first, key, rows }) => {
        const all = rows.every(s => selected.has(s.index_number));
        return <div className="batch-group" key={key}>
          <label><input type="checkbox" checked={all} disabled={busy}
            ref={node => { if (node) node.indeterminate = !all && rows.some(s => selected.has(s.index_number)); }}
            onChange={e => choose(rows, e.target.checked)} />
            <span>{first!.courses.title}<small>{first!.courses.course_string ?? first!.courses.subject_code} · {rows.length} {rows.length === 1 ? "section" : "sections"}</small></span>
          </label>
          <div>{rows.map(s => <button key={s.index_number} type="button" aria-pressed={selected.has(s.index_number)}
            aria-label={"Section " + s.section_number + ", index " + s.index_number} disabled={busy}
            onClick={() => choose([s], !selected.has(s.index_number))}>
            {selected.has(s.index_number) && "✓ "}{s.section_number} · {s.index_number}
          </button>)}</div>
        </div>;
      })}
      {limit < groups.length && <button className="btn btn-secondary" onClick={() => setLimit(n => n + 20)}>Show more courses</button>}
    </Sheet>}
  </>;
}
