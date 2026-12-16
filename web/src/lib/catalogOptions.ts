import { supabase } from "./supabase";
import { cachedCatalogSnapshot, warmCatalogSnapshot } from "./catalogSnapshot";
import type { Term } from "./term";

export type CatalogOptions = { subjects: { code: string; name: string }[]; cores: { code: string; name: string }[] };
type OptionRow = { subject_code: string; subject_description: string | null; core_codes: string[] | null;
  core_details?: { coreCode?: string; coreCodeDescription?: string }[] | null;
  section_listings?: Record<string, { core_codes?: string[] }> | null };

// One immutable array per catalog revision. The options loader and the
// background refresh listener can both receive that same revision.
const optionsForRows = new WeakMap<OptionRow[], CatalogOptions>();
export function buildCatalogOptions(rows: OptionRow[]): CatalogOptions {
  const cached = optionsForRows.get(rows);
  if (cached) return cached;
  const subjects = new Map<string, string>(), cores = new Map<string, { code: string; name: string }>();
  for (const row of rows) {
    subjects.set(row.subject_code, row.subject_description || row.subject_code);
    for (const code of [...(row.core_codes ?? []), ...Object.values(row.section_listings ?? {}).flatMap(listing => listing.core_codes ?? [])]) {
      const name = row.core_details?.find(core => core.coreCode?.toLowerCase() === code.toLowerCase())?.coreCodeDescription;
      const key = code.toLowerCase();
      if (!cores.has(key) || name) cores.set(key, { code, name: name || cores.get(key)?.name || code });
    }
  }
  const options = { subjects: [...subjects].map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name)),
    cores: [...cores.values()].sort((a, b) => a.code.localeCompare(b.code)) };
  optionsForRows.set(rows, options);
  return options;
}

const cache = new Map<string, { expires: number; options: CatalogOptions }>();
export async function getCatalogOptions(term: Term, signal: AbortSignal): Promise<CatalogOptions> {
  const key = `${term.year}:${term.code}`;
  const existing = cachedCatalogSnapshot(term);
  if (existing) return buildCatalogOptions(existing);
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.options;
  // Reuse the same download Search already started. Keep the paged fallback
  // available if the public catalog is unavailable.
  try {
    await warmCatalogSnapshot(term);
    signal.throwIfAborted();
    const courses = cachedCatalogSnapshot(term);
    if (courses) return buildCatalogOptions(courses);
  } catch {
    signal.throwIfAborted();
    const saved = cachedCatalogSnapshot(term);
    if (saved) return buildCatalogOptions(saved);
  }
  const rows: OptionRow[] = [];
  const page = (offset: number) => supabase.from("courses")
      .select("subject_code,subject_description,core_codes,core_details:raw->coreCodes,section_listings:raw->section_listings", { count: "exact" })
      .eq("term_year", term.year).eq("term_code", term.code).eq("campus", "NB")
      .order("id").range(offset, offset + 999).abortSignal(signal);
  const first = await page(0);
  if (first.error) throw first.error;
  rows.push(...((first.data ?? []) as OptionRow[]));
  if (first.count != null) {
    const offsets = Array.from({ length: Math.max(0, Math.ceil(first.count / 1000) - 1) }, (_, i) => (i + 1) * 1000);
    for (let i = 0; i < offsets.length; i += 4) {
      const pages = await Promise.all(offsets.slice(i, i + 4).map(async offset => {
        const result = await page(offset);
        if (result.error) throw result.error;
        return (result.data ?? []) as OptionRow[];
      }));
      rows.push(...pages.flat());
    }
  } else {
    for (let offset = 1000; rows.length === offset; offset += 1000) {
      const result = await page(offset);
      if (result.error) throw result.error;
      rows.push(...((result.data ?? []) as OptionRow[]));
    }
  }
  signal.throwIfAborted();
  const options = buildCatalogOptions(rows);
  cache.set(key, { options, expires: Date.now() + 5 * 60_000 });
  return options;
}
