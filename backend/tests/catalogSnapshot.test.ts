import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packCatalog, unpackCatalog } from "../../web/server/catalogSnapshot.js";
import type { Course, Section, ProfessorRmpMatch } from "../../web/src/types/db.js";

const course = { id: "bio", subject_code: "119", subject_description: "Biological Sciences", course_number: "101", course_string: "01:119:101", title: "GENERAL BIOLOGY", credits: 4, core_codes: ["NS"],
  section_listings: { "12346": { title: "BIOLOGY SEMINAR", credits: 1, core_codes: ["HST"], course_string: "11:119:101" } },
  sections: ["12345", "12346"].map((index, i) => ({ id: `section${i}`, index_number: index, section_number: `0${i + 1}`, instructors: ["Professor"], meeting_times: [], comments: null, open: true, private_field: "not exported" } as unknown as Section)),
} as Course & { sections: Section[] };
const professor = { instructor_name: "professor", avg_rating: 4.8, num_ratings: 30, confidence: 1, match_method: "exact", profile_url: "https://www.ratemyprofessors.com/professor/123", difficulty: 2, would_take_again_percent: 90 } as ProfessorRmpMatch;

test("compact snapshots preserve exact course listings and ratings but contain no cached seat claims", () => {
  const packed = packCatalog(2027, 1, [course], [professor]);
  const restored = unpackCatalog(packed);
  assert.equal(restored.courses[0].course_string, "01:119:101");
  assert.equal(restored.courses[0].section_listings!["12346"].course_string, "11:119:101");
  assert.equal(restored.ratings[0].avg_rating, 4.8);
  assert.ok(restored.courses[0].sections.every(section => section.open === null && section.availabilityCheckedAt === null));
  assert.doesNotMatch(JSON.stringify(packed), /private_field|not exported|"open"|availabilityCheckedAt/);
});

async function server() {
  const webRequire = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(webRequire.resolve("vite")).href);
  return createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error", server: { middlewareMode: true, hmr: false },
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"), "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test-key") } });
}

test("catalog API validates scope, covers later pages, and never caches failures", async () => {
  const vite = await server();
  const originalFetch = globalThis.fetch;
  let reads = 0, failed = false;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(String(input)); reads++;
    assert.equal(url.hostname, "example.test");
    if (failed) return new Response(JSON.stringify({ message: "invalid read" }), { status: 400 });
    const courses = url.pathname.endsWith("/courses");
    if (courses) {
      assert.equal(url.searchParams.get("campus"), "eq.NB");
      assert.equal(url.searchParams.get("term_year"), "eq.2027");
      assert.equal(url.searchParams.get("term_code"), "eq.1");
    }
    const offset = Number(url.searchParams.get("offset"));
    if (offset > 0) assert.doesNotMatch(new Headers(options.headers).get("prefer") ?? "", /count=exact/, "Later pages must not repeat the expensive total count");
    return new Response(JSON.stringify(courses ? offset === 0 ? Array(1000).fill(course) : [{ ...course, id: "later" }] : [professor]),
      { headers: { "content-range": courses ? `${offset}-${offset + 999}/1001` : "0-0/1" } });
  };
  try {
    const { createCatalogHandler } = await vite.ssrLoadModule("/api/catalog.ts");
    const handler = createCatalogHandler({ SUPABASE_URL: "https://example.test", VITE_SUPABASE_ANON_KEY: "test-key" });
    const run = async (query: object, method = "GET") => {
      let status = 0, body: any; const headers: Record<string, string> = {};
      await handler({ query, method }, { setHeader(name: string, value: string) { headers[name] = value; }, status(code: number) { status = code; return { json(value: unknown) { body = value; } }; } });
      return { status, body, headers };
    };
    assert.equal((await run({ year: "2027", term: "5" })).status, 400);
    assert.equal((await run({ year: "2027", term: "1" }, "POST")).status, 405);
    assert.equal(reads, 0);
    const result = await run({ year: "2027", term: "1" });
    assert.equal(result.status, 200); assert.equal(result.body.courses.length, 1001); assert.equal(reads, 3);
    assert.match(result.headers["Cache-Control"], /s-maxage=300/);
    assert.doesNotMatch(JSON.stringify(result.body), /test-key|"open"|private_field/);
    failed = true;
    const error = await run({ year: "2027", term: "1" });
    assert.equal(error.status, 502); assert.equal(error.headers["Cache-Control"], "no-store");
  } finally { globalThis.fetch = originalFetch; await vite.close(); }
});

test("background warming deduplicates; new queries and GPA filters use local metadata and fresh seats", async () => {
  const vite = await server();
  const originalFetch = globalThis.fetch;
  let snapshots = 0, seats = 0, fail = true, isOpen = true;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test");
    if (url.pathname === "/api/catalog") {
      snapshots++;
      if (fail) return new Response("failed", { status: 502 });
      return new Response(JSON.stringify(packCatalog(2027, 1, [course], [professor])));
    }
    if (url.pathname === "/api/availability") { seats++; return new Response(JSON.stringify({ openIndexes: isOpen ? ["12345"] : [], checkedAt: new Date().toISOString() })); }
    if (url.pathname.endsWith("/summaries.json")) return new Response(JSON.stringify({ "01:119:101": [3.7, 100] }));
    throw new Error(`Unexpected DB request during local search: ${url.pathname}`);
  };
  try {
    const { warmCatalogSnapshot } = await vite.ssrLoadModule("/src/lib/catalogSnapshot.ts");
    const { searchCourses } = await vite.ssrLoadModule("/src/lib/courses.ts");
    const term = { year: 2027, code: 1 };
    await assert.rejects(warmCatalogSnapshot(term));
    fail = false;
    await Promise.all(Array.from({ length: 20 }, () => warmCatalogSnapshot(term)));
    assert.equal(snapshots, 2, "Failure is retryable; concurrent warming makes one successful request");
    const run = (filters: object) => searchCourses({ term, ...filters }, new AbortController().signal);
    const sorted = await run({ query: "biology", minRating: 4, minRatingCount: 10 });
    assert.equal(sorted.length, 2); assert.equal(sorted[0].professorRating.avg_rating, 4.8);
    assert.deepEqual((await run({ minGpa: 3.5, coreCodes: ["NS"], availability: "open" })).map((s: Section) => s.index_number), ["12345"]);
    assert.equal((await run({ query: "12346", minGpa: 3.5 })).length, 0, "SEBS alternate cannot inherit SAS grades");
    assert.equal((await run({ query: "12345", subjectCode: "160" })).length, 0);
    isOpen = false;
    assert.equal((await run({ query: "biology", availability: "open" })).length, 0, "Cached catalog cannot keep seats open");
    assert.equal(seats, 5); assert.equal(snapshots, 2);
  } finally { globalThis.fetch = originalFetch; await vite.close(); }
});

test("matching cards render before a held seat feed, while availability filters wait and aborted searches stay cancelled", async () => {
  const vite = await server();
  const originalFetch = globalThis.fetch;
  let release!: () => void;
  let gate = Promise.resolve();
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test");
    if (url.pathname === "/api/catalog") return new Response(JSON.stringify(packCatalog(2027, 1, [course], [professor])));
    if (url.pathname === "/api/availability") {
      await gate;
      return new Response(JSON.stringify({ openIndexes: ["12345"], checkedAt: new Date().toISOString() }));
    }
    throw new Error(`Unexpected metadata request: ${url.pathname}`);
  };
  try {
    const { warmCatalogSnapshot } = await vite.ssrLoadModule("/src/lib/catalogSnapshot.ts");
    const { searchCourses, browseSections, getCourseSections } = await vite.ssrLoadModule("/src/lib/courses.ts");
    const term = { year: 2027, code: 1 };
    await warmCatalogSnapshot(term);
    for (const browse of [false, true]) {
      gate = new Promise<void>(resolve => { release = resolve; });
      let preview!: Section[]; let completed = false;
      let previewed!: () => void;
      const ready = new Promise<void>(resolve => { previewed = resolve; });
      const onPreview = (sections: Section[]) => { preview = sections; previewed(); };
      const signal = new AbortController().signal;
      const running = (browse ? browseSections(term, signal, true, "all", onPreview) : searchCourses({ term, query: "biology", sortByRating: true }, signal, onPreview))
        .then((sections: Section[]) => { completed = true; return sections; });
      try {
        await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error("Preview waited for seats")), 1000))]);
        assert.equal(completed, false);
        assert.equal(preview.length, 2);
        assert.ok(preview.every(section => section.open === null && section.availabilityCheckedAt === null), "Preview must not claim seats are open or closed");
      } finally { release(); }
      const verified = await running;
      assert.deepEqual(verified.map(section => section.open), [true, false]);
    }
    for (const availability of ["open", "closed"]) {
      let previews = 0;
      const sections = await searchCourses({ term, query: "biology", availability }, new AbortController().signal, () => { previews++; });
      assert.equal(previews, 0, "Availability-filtered results require fresh verification");
      assert.ok(sections.every((section: Section) => section.open === (availability === "open")));
    }
    const detail = await getCourseSections("bio");
    assert.deepEqual(detail.map((s: Section) => s.section_number), ["01", "02"], "Course details retain normal section order");
    assert.equal(detail[1].courses.course_string, "11:119:101", "Cached detail uses the exact section listing");
    assert.deepEqual(detail.map((s: Section) => s.open), [true, false], "Cached metadata still receives a new live seat check");
    const cancelled = new AbortController();
    cancelled.abort();
    let previews = 0;
    await assert.rejects(searchCourses({ term, query: "biology" }, cancelled.signal, () => { previews++; }));
    assert.equal(previews, 0);
  } finally { release?.(); globalThis.fetch = originalFetch; await vite.close(); }
});
