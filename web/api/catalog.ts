import { createClient } from "@supabase/supabase-js";
import { CATALOG_COLUMNS, RATING_COLUMNS, packCatalog, type CatalogSnapshot } from "../server/catalogSnapshot.ts";
import { PublicReadCache } from "../server/publicReadCache.ts";
import type { Course, Section, ProfessorRmpMatch } from "../src/types/db.ts";

type Request = { method?: string; query: Record<string, string | string[] | undefined> };
type Response = { setHeader(name: string, value: string): void; status(code: number): { json(value: unknown): void } };

export function createCatalogHandler(env: Record<string, string | undefined>, now = Date.now) {
  // The CDN is the first layer. These bounded, instance-local caches also share
  // misses across query-string variants and share the rating directory across semesters.
  const catalogs = new PublicReadCache<{ body: CatalogSnapshot; ratingsExpireAt: number }>(4, 300_000, now, value => value.ratingsExpireAt);
  const ratingDirectory = new PublicReadCache<ProfessorRmpMatch[]>(1, 300_000, now);
  return async function handler(req: Request, res: Response) {
    const year = Number(req.query.year), code = Number(req.query.term);
    res.setHeader("Cache-Control", "no-store");
    if (req.method && req.method !== "GET") { res.status(405).json({ error: "Method not allowed" }); return; }
    if (!Number.isInteger(year) || year < 2000 || year > 2100 || ![0, 1, 7, 9].includes(code)) { res.status(400).json({ error: "Invalid semester" }); return; }
    const url = env.SUPABASE_URL ?? env.VITE_SUPABASE_URL;
    const key = env.VITE_SUPABASE_ANON_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) { res.status(503).json({ error: "Catalog unavailable" }); return; }
    try {
      const snapshot = await catalogs.read(`${year}:${code}`, async () => {
        const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
        const signal = AbortSignal.timeout(20_000);
        async function pages(table: "courses" | "professor_rmp_matches", columns: string) {
          const page = (offset: number) => {
            // Count once; repeating counts and joining many large pages at
            // once can exceed the public database's statement timeout.
            let query = client.from(table).select(columns, offset === 0 ? { count: "exact" } : undefined).order(table === "courses" ? "id" : "instructor_name").range(offset, offset + 999).abortSignal(signal);
            if (table === "courses") query = query.eq("term_year", year).eq("term_code", code).eq("campus", "NB");
            return query;
          };
          const first = await page(0);
          if (first.error) throw first.error;
          const rows = [...(first.data ?? [])];
          if (first.count != null) {
            const offsets = Array.from({ length: Math.max(0, Math.ceil(first.count / 1000) - 1) }, (_, i) => (i + 1) * 1000);
            for (let i = 0; i < offsets.length; i += 2) {
              const next = await Promise.all(offsets.slice(i, i + 2).map(async offset => {
                const result = await page(offset); if (result.error) throw result.error; return result.data ?? [];
              }));
              rows.push(...next.flat());
            }
          } else {
            for (let offset = 1000; rows.length === offset; offset += 1000) {
              const result = await page(offset); if (result.error) throw result.error; rows.push(...(result.data ?? []));
            }
          }
          return rows;
        }
        const [courses, ratings] = await Promise.all([pages("courses", CATALOG_COLUMNS),
          ratingDirectory.read("directory", async () => await pages("professor_rmp_matches", RATING_COLUMNS) as unknown as ProfessorRmpMatch[])]);
        return { body: packCatalog(year, code, courses as unknown as (Course & { sections: Section[] })[], ratings.value),
          // Bound the combined catalog by the oldest reused metadata's expiration.
          ratingsExpireAt: ratings.expires };
      });
      const { body } = snapshot.value;
      const remainingSeconds = Math.max(0, Math.floor((snapshot.expires - now()) / 1000));
      // Do not let a hot-instance hit restart a whole five-minute CDN lifetime.
      // Only public catalog/RMP metadata is cached. This endpoint contains
      // no watches, subscriptions, credentials, or open/closed seat flags.
      res.setHeader("Cache-Control", `public, max-age=0, s-maxage=${remainingSeconds}, stale-while-revalidate=60`);
      res.status(200).json(body);
    } catch (error) {
      console.error("[catalog] snapshot failed:", error instanceof Error ? error.message : (error as { message?: string })?.message ?? "Unknown error");
      res.status(502).json({ error: "Couldn't load the catalog. Try again." });
    }
  };
}

export default createCatalogHandler(process.env);
