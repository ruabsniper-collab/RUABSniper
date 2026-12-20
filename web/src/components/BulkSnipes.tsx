import { MIN_TRAVEL, TRAVEL_OPTIONS } from "../lib/campus";
import { useState } from "react";
import type { SectionWithCourse } from "../types/db";
import type { Term } from "../lib/term";
import { groupByCourse, newMatches } from "../lib/snipeGroups";
import { addMatchingWatches } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { showToast } from "../lib/toast";
import { haptic } from "../lib/haptics";
import { getActiveSchedule } from "../lib/schedule";
import { fits } from "../lib/plan";
import { Sheet } from "./Sheet";

export function BulkSnipes({ sections, existing, term, firstWatch, refresh, disabled }: {
  sections: SectionWithCourse[]; existing: ReadonlyMap<string, string>; term: Term;
  firstWatch: boolean; refresh: () => Promise<void>; disabled: boolean;
}) {
  const [saving, setSaving] = useState<string | null>(null);
  const [smart, setSmart] = useState<string | null>(null);
  const [rating, setRating] = useState(0);
  const [buffer, setBuffer] = useState(MIN_TRAVEL);
  const [schedule,setSchedule] = useState<ReturnType<typeof getActiveSchedule> | null>(null);
  // A course page can include distinct listings with a shared course ID.
  const groups = groupByCourse(sections, row => row);

  async function save(key: string, rows: SectionWithCourse[]) {
    if (saving || disabled || !rows.length) return;
    setSaving(key);
    try {
      const { added } = await addMatchingWatches(term, rows.map(s => s.index_number), "all");
      if (added.length) {
        haptic("confirm");
        void maybePromptAfterAddingWatch(firstWatch).catch(() => showToast("Check notification permissions in Settings."));
      }
      setSmart(null);
      showToast(added.length ? "Added " + added.length + (added.length === 1 ? " snipe" : " snipes") : "Already sniping these sections", "success");
    } catch {
      showToast("Couldn’t save every section. Retry the remaining snipes.");
    } finally {
      try { await refresh(); } finally { setSaving(null); }
    }
  }

  return <>{groups.map(({ key, first, rows }) => {
    if (!first || rows.length < 2) return null;
    const remaining = newMatches(rows, existing, term);
    const done = !remaining.length;
    const matches = schedule && smart === key ? remaining.filter(s => fits(s, schedule.blocks, buffer, rating)) : [];
    return <div key={key} className="bulk-actions">
    <button type="button" className="btn snipe-all" data-done={done}
      disabled={disabled || saving !== null || done} onClick={() => save(key, remaining)}>
      {saving === key ? "Saving…" : done ? "✓ Sniping all sections" : "Snipe all"}
      {groups.length > 1 && " · " + first.courses.title}
    </button>
    {!done && <button className="plan-link" disabled={disabled || !!saving}
      onClick={() => {
        try { setSchedule(getActiveSchedule()); setSmart(key); }
        catch { showToast("Couldn’t read your schedule. Check browser storage."); }
      }}>Smart snipe</button>}
    {smart === key && schedule && !done && <Sheet title="Smart snipe" busy={!!saving}
      subtitle={schedule.blocks.length ? "Avoids overlaps with “" + schedule.name + "”." : "No classes saved in “" + schedule.name + "”."}
      onClose={() => setSmart(null)}
      actions={<button className="btn" disabled={!matches.length || !!saving || disabled}
        onClick={() => save(key,matches)}>{saving ? "Saving…" : "Snipe " + matches.length + (matches.length === 1 ? " section" : " sections")}</button>}>
      <div className="plan-controls">
        <label>Professor rating<select className="input" value={rating} onChange={e => setRating(Number(e.target.value))}>
          <option value={0}>Any rating</option>{[3,3.5,4,4.5].map(v => <option value={v} key={v}>{v}+ on RMP</option>)}
        </select></label>
        {!!schedule.blocks.length && <TravelGap value={buffer} change={setBuffer} />}
      </div>
      <p className="plan-note">Only new sections with posted times. Includes open and closed seats.</p>
      <div className="plan-tags" aria-live="polite">{matches.length ? matches.map(s =>
        <span key={s.index_number}>Sec {s.section_number}</span>) : "No new sections match."}</div>
    </Sheet>}
    </div>;
  })}</>;
}

export function TravelGap({value,change}:{value:number;change:(v:number)=>void}) {
  return <label>Min. travel time<select className="input" value={value} onChange={e=>change(Number(e.target.value))}>
    {TRAVEL_OPTIONS.map(v=><option key={v} value={v}>{v} min</option>)}
  </select></label>;
}
