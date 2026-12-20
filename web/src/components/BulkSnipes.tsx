import { useState } from "react";
import type { SectionWithCourse } from "../types/db";
import type { Term } from "../lib/term";
import { groupByCourse, newMatches } from "../lib/snipeGroups";
import { addMatchingWatches } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { showToast } from "../lib/toast";
import { haptic } from "../lib/haptics";

export function BulkSnipes({ sections, existing, term, firstWatch, refresh, disabled }: {
  sections: SectionWithCourse[]; existing: ReadonlyMap<string, string>; term: Term;
  firstWatch: boolean; refresh: () => Promise<void>; disabled: boolean;
}) {
  const [saving, setSaving] = useState<string | null>(null);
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
      showToast(added.length ? "Added " + added.length + (added.length === 1 ? " snipe" : " snipes") : "Already sniping all sections", "success");
    } catch {
      showToast("Couldn’t save every section. Tap Snipe all to retry.");
    } finally {
      await refresh();
      setSaving(null);
    }
  }

  return <>{groups.map(({ key, first, rows }) => {
    if (!first || rows.length < 2) return null;
    const remaining = newMatches(rows, existing, term);
    const done = !remaining.length;
    return <button type="button" className="btn snipe-all" key={key} data-done={done}
      disabled={disabled || saving !== null || done} onClick={() => save(key, remaining)}>
      {saving === key ? "Saving…" : done ? "✓ Sniping all sections" : "Snipe all"}
      {groups.length > 1 && " · " + first.courses.title}
    </button>;
  })}</>;
}
