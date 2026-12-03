import { unpackCatalog, type CatalogSnapshot } from "../../server/catalogSnapshot";
import { seedProfessorRatings } from "./professorRatings";
import type { Term } from "./term";

const cache = new Map<string, { expires: number; data: ReturnType<typeof unpackCatalog> }>();
const pending = new Map<string, Promise<void>>();
const termKey = (term: Term) => `${term.year}:${term.code}`;

export function cachedCatalogSnapshot(term: Term) {
  const entry = cache.get(termKey(term));
  if (!entry || entry.expires <= Date.now()) return null;
  seedProfessorRatings(entry.data.ratings, entry.expires);
  return entry.data.courses;
}

export function cachedCourseSnapshot(courseId: string) {
  for (const entry of cache.values()) {
    if (entry.expires <= Date.now()) continue;
    const course = entry.data.courses.find(course => course.id === courseId);
    if (course) {
      seedProfessorRatings(entry.data.ratings, entry.expires);
      return course;
    }
  }
  return null;
}

/** Warm once in the background; keystrokes keep their independent abort signals. */
export function warmCatalogSnapshot(term: Term, force = false): Promise<void> {
  const key = termKey(term);
  if (!force && cachedCatalogSnapshot(term)) return Promise.resolve();
  let request = pending.get(key);
  if (!request) {
    request = fetch(`/api/catalog?year=${term.year}&term=${term.code}`, { signal: AbortSignal.timeout(25_000) }).then(async response => {
      if (!response.ok) throw new Error("Catalog snapshot unavailable");
      const body = await response.json() as CatalogSnapshot;
      if (body.year !== term.year || body.code !== term.code) throw new Error("Wrong catalog semester");
      const data = unpackCatalog(body);
      if (cache.size >= 2) cache.delete(cache.keys().next().value!);
      cache.set(key, { data, expires: Date.now() + 5 * 60_000 });
    }).finally(() => { pending.delete(key); });
    pending.set(key, request);
  }
  return request;
}
