import { FALLBACK_MS } from "./catalogStorage";
import { supabase } from "./supabase";
import type { ProfessorRmpMatch } from "../types/db";
import { directoryKey, reviewedName } from "./courseInstructors";
import { trustedRating } from "./professorIdentity";

const TTL_MS = 10 * 60_000;
const cache = new Map<string, { expires: number; rating: ProfessorRmpMatch | null }>();
let completeUntil = 0;
const COLUMNS = "instructor_name,rmp_legacy_id,rmp_first_name,rmp_last_name,rmp_department,avg_rating,num_ratings,would_take_again_percent,difficulty,profile_url,confidence,match_method,updated_at";

function validateDirectoryRating(rating: ProfessorRmpMatch) {
  const checked = { ...rating, instructor_name: reviewedName(rating.instructor_name, rating.rmp_legacy_id) };
  return trustedRating(checked) ? checked : null;
}

// Keep the catalog's directory separate from individual lookup responses.
// Only validate profiles that actually appear on screen or in a filter.
type Directory = { raw: Map<string,ProfessorRmpMatch>; checked: Map<string,ProfessorRmpMatch|null> };
let snapshot: (Directory & {expires:number}) | undefined;
export function seedProfessorRatings(ratings: ProfessorRmpMatch[], expires: number) {
  if (snapshot && snapshot.expires > expires) return;
  snapshot = { raw: new Map(ratings.map(r => [r.instructor_name, r])), checked: new Map(), expires };
}

function fromDirectory(directory: Directory, name: string) {
  const key = directoryKey(name);
  if (!directory.checked.has(key)) {
    const raw = directory.raw.get(key);
    directory.checked.set(key, raw ? validateDirectoryRating(raw) : null);
  }
  const rating = directory.checked.get(key);
  return rating?.instructor_name === name ? rating : null;
}

/** Public RMP metadata changes slowly; seats are never stored in this cache. */
export async function loadProfessorRatings(names: string[], signal?: AbortSignal): Promise<Map<string, ProfessorRmpMatch>> {
  signal?.throwIfAborted();
  const now = Date.now();
  if (snapshot && snapshot.expires + FALLBACK_MS > now && (snapshot.expires >= completeUntil || completeUntil <= now)) {
    const result = new Map<string, ProfessorRmpMatch>();
    for (const name of new Set(names)) {
      const rating = fromDirectory(snapshot, name);
      if (rating) result.set(name, rating);
    }
    return result;
  }
  const unique = [...new Set(names)];
  const missing = [...new Set(unique.map(directoryKey))].filter(name => (cache.get(name)?.expires ?? completeUntil) <= now);
  const loaded: ProfessorRmpMatch[] = [];
  if (missing.length > 300) {
    // A broad search used to issue dozens of name-list requests. Load the
    // public directory in larger pages instead, then reuse it across tabs.
    const page = (offset: number) => {
      const query = supabase.from("professor_rmp_matches").select(COLUMNS, { count: "exact" })
        .order("instructor_name").range(offset, offset + 999);
      return signal ? query.abortSignal(signal) : query;
    };
    const first = await page(0);
    if (first.error) throw first.error;
    loaded.push(...((first.data ?? []) as ProfessorRmpMatch[]));
    if (first.count != null) {
      const offsets = Array.from({ length: Math.max(0, Math.ceil(first.count / 1000) - 1) }, (_, i) => (i + 1) * 1000);
      for (let i = 0; i < offsets.length; i += 4) {
        const pages = await Promise.all(offsets.slice(i, i + 4).map(async offset => {
          const result = await page(offset);
          if (result.error) throw result.error;
          return (result.data ?? []) as ProfessorRmpMatch[];
        }));
        loaded.push(...pages.flat());
      }
    } else {
      for (let offset = 1000; loaded.length === offset; offset += 1000) {
        const result = await page(offset);
        if (result.error) throw result.error;
        loaded.push(...((result.data ?? []) as ProfessorRmpMatch[]));
      }
    }
    signal?.throwIfAborted();
    cache.clear();
    completeUntil = Date.now() + TTL_MS;
  } else {
    for (let offset = 0; offset < missing.length; offset += 400) {
      const pages = await Promise.all([0, 100, 200, 300].filter(start => offset + start < missing.length).map(async start => {
        let query = supabase.from("professor_rmp_matches").select(COLUMNS).in("instructor_name", missing.slice(offset + start, offset + start + 100));
        if (signal) query = query.abortSignal(signal);
        const { data, error } = await query;
        if (error) throw error;
        return (data ?? []) as ProfessorRmpMatch[];
      }));
      loaded.push(...pages.flat());
    }
  }
  signal?.throwIfAborted();
  const expires = Date.now() + TTL_MS;
  for (const [name, entry] of cache) if (entry.expires <= now) cache.delete(name);
  for (const name of missing) cache.set(name, { expires, rating: null });
  for (const rating of loaded) cache.set(rating.instructor_name, { expires, rating: validateDirectoryRating(rating) });
  return new Map(unique.flatMap(name => {
    const rating = cache.get(directoryKey(name))?.rating;
    return rating?.instructor_name === name ? [[name, rating] as const] : [];
  }));
}
