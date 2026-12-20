import { unpackCatalog, type CatalogSnapshot } from "../../server/catalogSnapshot";
import { seedProfessorRatings } from "./professorRatings";
import { indexLocalCourses } from "./courseSearch";
import type { Term } from "./term";
import { sectionWithCourse } from "./sectionListings";
import { FALLBACK_MS, readStoredCatalog, storeCatalog } from "./catalogStorage";
import type { SectionWithCourse } from "../types/db";

const cache = new Map<string, { expires: number; data: ReturnType<typeof unpackCatalog>; sections: SectionWithCourse[]; byIndex: Map<string, SectionWithCourse> }>();
const pending = new Map<string, Promise<void>>();
const termKey = (term: Term) => `${term.year}:${term.code}`;

const listeners = new Set<(key: string) => void>();
export function onCatalogChange(term: Term, notify: () => void) {
  const key = termKey(term);
  const handle = (changed: string) => { if (changed === key) notify(); };
  listeners.add(handle);
  return () => { listeners.delete(handle); };
}

export function usingSavedCatalog(term: Term) {
  const expires = cache.get(termKey(term))?.expires;
  return expires !== undefined && expires <= Date.now() && expires + FALLBACK_MS > Date.now();
}

// Let a search join a catalog load that's almost done (especially a disk
// restore). A slow catalog must never block the smaller database fallback.
export async function joinCatalogLoad(term: Term, signal: AbortSignal) {
  const loading = pending.get(termKey(term));
  if (!loading || cachedSectionSnapshot(term)) return;
  signal.throwIfAborted();
  await new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const unsubscribe = onCatalogChange(term, finish);
    const timer = setTimeout(finish, 60);
    signal.addEventListener("abort", finish, { once: true });
    loading.then(finish, finish);
  });
  signal.throwIfAborted();
}

// Refresh a minute before the actual expiry, including after restoring from disk.
export function catalogRefreshDelay(term: Term): number {
  const entry = cache.get(termKey(term));
  return entry ? Math.max(0, entry.expires - Date.now() - 60_000) : 0;
}

export function cachedCatalogSnapshot(term: Term) {
  const entry = cache.get(termKey(term));
  if (!entry || entry.expires + FALLBACK_MS <= Date.now()) return null;
  return entry.data.courses;
}

export function cachedSectionSnapshot(term:Term) {
  const entry=cache.get(termKey(term));
  return entry && entry.expires + FALLBACK_MS > Date.now() ? entry.sections : null;
}

export function cachedIndex(term: Term, index: string) {
  const entry = cache.get(termKey(term));
  return entry && entry.expires + FALLBACK_MS > Date.now() ? entry.byIndex.get(index) : undefined;
}

export function cachedBrowseOrder(term: Term) {
  const sections = cachedSectionSnapshot(term);
  if (!sections) return null;
  let sorted = browseOrders.get(sections);
  if (!sorted) {
    sorted = [...sections].sort((a,b) => a.courses.subject_code.localeCompare(b.courses.subject_code)
      || a.courses.course_number.localeCompare(b.courses.course_number)
      || a.section_number.localeCompare(b.section_number) || a.id.localeCompare(b.id));
    browseOrders.set(sections, sorted);
  }
  return sorted;
}
const browseOrders = new WeakMap<SectionWithCourse[], SectionWithCourse[]>();

export function cachedCourseSnapshot(courseId: string) {
  for (const entry of cache.values()) {
    if (entry.expires + FALLBACK_MS <= Date.now()) continue;
    const course = entry.data.courses.find(course => course.id === courseId);
    if (course) {
      return course;
    }
  }
  return null;
}

/** Warm once in the background; keystrokes keep their independent abort signals. */
export function warmCatalogSnapshot(term: Term, force = false): Promise<void> {
  const key = termKey(term);
  if (!force && cachedCatalogSnapshot(term) && !usingSavedCatalog(term)) return Promise.resolve();
  let request = pending.get(key);
  if (!request) {
    const publish=(body:CatalogSnapshot,expires:number)=>{
      if(body.year!==term.year || body.code!==term.code) throw new Error("Wrong catalog semester");
      const data=unpackCatalog(body);
      const sections=data.courses.flatMap(course=>course.sections.map(section=>sectionWithCourse(section,course)));
      if(cache.size>=2 && !cache.has(key)) cache.delete(cache.keys().next().value!);
      cache.set(key,{data,sections,expires,byIndex:new Map(sections.map(s => [s.index_number, s]))});
      seedProfessorRatings(data.ratings,expires);
      indexLocalCourses(sections, () => cache.get(key)?.sections === sections);
      for (const notify of listeners) notify(key);
    };
    request = (async()=>{
      if(!force && !cachedCatalogSnapshot(term)){
        const stored=await readStoredCatalog(term);
        if(stored){try{publish(stored.body,stored.expires);if (stored.expires > Date.now()) return;}catch{/* Rebuild malformed cached metadata from the network. */}}
      }
      const response=await fetch(`/api/catalog?year=${term.year}&term=${term.code}`, { signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error("Catalog snapshot unavailable");
      // Retain the exact public payload for the disk cache. Serializing the
      // entire semester again while the first cards render stalls scrolling.
      const json = await response.text();
      const body = JSON.parse(json) as CatalogSnapshot;
      const expires=Date.now()+5*60_000;
      if (!body.courses?.length && cachedSectionSnapshot(term)?.length) throw new Error("Empty catalog refresh");
      publish(body,expires);
      void storeCatalog(term,json,expires);
    })().finally(() => { pending.delete(key); });
    pending.set(key, request);
  }
  return request;
}
