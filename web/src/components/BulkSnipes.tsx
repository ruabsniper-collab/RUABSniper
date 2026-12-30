import { useState } from "react";
import type { SectionWithCourse } from "../types/db";
import type { Term } from "../lib/term";
import { groupByCourse, newMatches } from "../lib/snipeGroups";
import { addMatchingWatches } from "../lib/watches";
import { maybePromptAfterAddingWatch } from "../lib/push";
import { showToast } from "../lib/toast";
import { haptic } from "../lib/haptics";

import { SmartSnipe } from "./SmartSnipe";
import { CheckIcon, SettingsIcon } from "./icons";

export function BulkSnipes({ sections, existing, term, firstWatch, refresh, disabled }: {
  sections: SectionWithCourse[]; existing: ReadonlyMap<string, string>; term: Term;
  firstWatch: boolean; refresh: () => Promise<void>; disabled: boolean;
}) {
  const [smart,setSmart] = useState<string|null>(null);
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
      setSmart(null);
      showToast(added.length ? "Added " + added.length + (added.length === 1 ? " snipe" : " snipes") : "Already sniping these sections", "success");
    } catch {
      showToast("Couldn’t save every section. Try again for the remaining sections.");
    } finally {
      try { await refresh(); } finally { setSaving(null); }
    }
  }

  return <>{groups.map(({ key, first, rows }) => {
    if (!first || rows.length < 2) return null;
    const remaining = newMatches(rows, existing, term);
    const done = !remaining.length;
    return <div key={key} className="bulk-actions"><button type="button" className="btn snipe-all" key={key} data-done={done}
      disabled={disabled || saving !== null || done} onClick={() => save(key, remaining)}>
      {saving === key ? "Saving…" : done ? <><CheckIcon /> Sniping all sections</> : remaining.length === 1 ? "Snipe 1 section" : `Snipe all ${remaining.length}`}
      {groups.length > 1 && " · " + first.courses.title}
    </button>
    {!done && <button type="button" disabled={disabled || !!saving} className="plan-link" aria-haspopup="dialog" onClick={()=>setSmart(key)}><SettingsIcon /> Filter &amp; snipe</button>}
    {smart===key && !done && <SmartSnipe rows={remaining} busy={!!saving} disabled={disabled} close={()=>setSmart(null)} save={items=>save(key,items)} />}
    </div>;
  })}</>;
}
