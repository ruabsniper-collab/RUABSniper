import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packCatalog, unpackCatalog } from "../../web/server/catalogSnapshot.js";
import { PublicReadCache } from "../../web/server/publicReadCache.js";
import type { Course, Section, ProfessorRmpMatch } from "../../web/src/types/db.js";

const course = { id: "bio", subject_code: "119", subject_description: "Biological Sciences", course_number: "101", course_string: "01:119:101", title: "GENERAL BIOLOGY", credits: 4, core_codes: ["NS"],
  section_listings: { "12346": { title: "BIOLOGY SEMINAR", credits: 1, core_codes: ["HST"], course_string: "11:119:101" } },
  sections: ["12345", "12346"].map((index, i) => ({ id: `section${i}`, index_number: index, section_number: `0${i + 1}`, instructors: ["Professor, Pat"], meeting_times: [], comments: null, open: true, private_field: "not exported" } as unknown as Section)),
} as Course & { sections: Section[] };
const professor = { instructor_name: "professor, pat", rmp_first_name: "Pat", rmp_last_name: "Professor", rmp_legacy_id: "123", avg_rating: 4.8, num_ratings: 30, confidence: 1, match_method: "exact", profile_url: "https://www.ratemyprofessors.com/professor/123", difficulty: 2, would_take_again_percent: 90 } as ProfessorRmpMatch;

test("compact snapshots preserve exact course listings and ratings but contain no cached seat claims", () => {
  const packed = packCatalog(2027, 1, [course], [professor]);
  const restored = unpackCatalog(packed);
  assert.equal(restored.courses[0].course_string, "01:119:101");
  assert.equal(restored.courses[0].section_listings!["12346"].course_string, "11:119:101");
  assert.equal(restored.ratings[0].avg_rating, 4.8);
  assert.equal(restored.ratings[0].rmp_first_name, "Pat", "Compact data must preserve identity checks rather than hiding every RMP result");
  assert.throws(() => unpackCatalog({ ...packed, version: 1 } as unknown as Parameters<typeof unpackCatalog>[0]), /Invalid catalog/);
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
  let reads = 0, failed = false, now = 1_000;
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
    const handler = createCatalogHandler({ SUPABASE_URL: "https://example.test", VITE_SUPABASE_ANON_KEY: "test-key" }, () => now);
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
    now += 300_000;
    const error = await run({ year: "2027", term: "1" });
    assert.equal(error.status, 502); assert.equal(error.headers["Cache-Control"], "no-store");
    failed = false;
    assert.equal((await run({ year: "2027", term: "1" })).status, 200, "Failed refreshes remain retryable");
  } finally { globalThis.fetch = originalFetch; await vite.close(); }
});

test("twenty catalog clients share paginated database reads; cached hits and other semesters reuse public metadata without extending its age", async () => {
  const vite = await server(), originalFetch = globalThis.fetch;
  let now = 1_000, reads = 0, ratings = 0;
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "example.test");
    reads++;
    await new Promise(resolve => setTimeout(resolve, 20));
    const isCourse = url.pathname.endsWith("/courses");
    if (!isCourse) ratings++;
    const offset = Number(url.searchParams.get("offset"));
    return new Response(JSON.stringify(isCourse ? offset ? [{ ...course, id: "later" }] : Array(1000).fill(course) : [professor]),
      { headers: { "content-range": isCourse ? `${offset}-${offset + 999}/1001` : "0-0/1" } });
  };
  try {
    const { createCatalogHandler } = await vite.ssrLoadModule("/api/catalog.ts");
    const handler = createCatalogHandler({ SUPABASE_URL: "https://example.test", VITE_SUPABASE_ANON_KEY: "test-key" }, () => now);
    const run = async (code = 1, variant = 0) => {
      let status = 0, body: any; const headers: Record<string, string> = {};
      await handler({ query: { year: "2027", term: String(code), variant: String(variant) } }, {
        setHeader(name: string, value: string) { headers[name] = value; },
        status(code: number) { status = code; return { json(value: unknown) { body = value; } }; },
      });
      return { status, body, headers };
    };
    const coldStart = performance.now();
    const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => run(1, i)));
    const coldMs = Math.round(performance.now() - coldStart);
    assert.ok(responses.every(response => response.status === 200 && response.body.courses.length === 1001));
    assert.equal(reads, 3, "Twenty origin requests share one three-page catalog build, rather than sixty page downloads");
    now += 120_000;
    const warmStart = performance.now(), warm = await run();
    const warmMs = Math.round(performance.now() - warmStart);
    assert.equal(reads, 3); assert.match(warm.headers["Cache-Control"], /s-maxage=180/);
    assert.equal(warm.body.builtAt, responses[0].body.builtAt);
    const fall = await run(9);
    assert.equal(fall.body.code, 9); assert.equal(reads, 5); assert.equal(ratings, 1);
    assert.match(fall.headers["Cache-Control"], /s-maxage=180/, "Reusing ratings cannot give old data a new five-minute lifetime");
    now += 180_000;
    await Promise.all([run(1), run(9)]);
    assert.equal(reads, 10); assert.equal(ratings, 2, "Both catalogs refresh when their shared ratings expire");
    assert.doesNotMatch(JSON.stringify(responses[0].body), /test-key|"open"|private_field/);
    console.log(`[catalog-burst] ${JSON.stringify({ simulatedClients: 20, databaseReads: 3, unsharedReads: 60, coldMs, warmMs, liveDatabase: false })}`);
  } finally { globalThis.fetch = originalFetch; await vite.close(); }
});

test("public cache bounds simultaneous refreshes, retries errors, and never serves expired results during an outage", async () => {
  let now = 0, release!: (value: number) => void;
  const cache = new PublicReadCache<number>(1, 300_000, () => now);
  const one = cache.read("spring", () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  assert.equal(cache.read("spring", async () => 999), one);
  await assert.rejects(cache.read("fall", async () => 2), /capacity/);
  release(1); assert.equal((await one).value, 1);
  now = 300_000;
  await assert.rejects(cache.read("spring", async () => { throw Error("offline"); }), /offline/);
  assert.equal((await cache.read("spring", async () => 2)).value, 2);
  assert.equal((await cache.read("fall", async () => 3)).value, 3);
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
    assert.equal((await run({query:'biolgy',minRatingCount:10})).length,2,'A typo uses local catalog data and retains RMP filtering');
    assert.deepEqual((await run({query:'seminra'})).map((s:Section)=>s.index_number),['12346'],'Alternate listing titles stay separate during typo recovery');
    assert.equal((await run({query:'12347'})).length,0,'Index numbers are never corrected to another section');
    assert.equal((await run({query:'NSs',searchScope:'core'})).length,0,'Core codes remain exact');
    assert.equal((await run({ query: "Pat Professor" })).length, 2);
    assert.equal((await run({ query: "Professor, Pat", minGradeCount: 100 })).length, 1);
    assert.equal((await run({ query: "Pat Professor", minGradeCount: 101 })).length, 0);
    const { getSectionByIndex } = await vite.ssrLoadModule("/src/lib/courses.ts");
    const { getCatalogOptions } = await vite.ssrLoadModule("/src/lib/catalogOptions.ts");
    const options = await getCatalogOptions(term, new AbortController().signal);
    assert.equal(options.subjects.length, 1);
    assert.equal((await getSectionByIndex("12345", term)).open, false);
    isOpen = true;
    assert.equal((await getSectionByIndex("12345", term)).open, true);
    assert.equal(snapshots,2,'Keystrokes do not download the catalog again');
  } finally { globalThis.fetch = originalFetch; await vite.close(); }
});

test('a cold typo miss shares catalog warming, respects filters, and cancels promptly without cancelling other searches',async()=>{
  const vite=await server();const originalFetch=globalThis.fetch;
  let downloads=0,release!:()=>void,catalogStarted!:()=>void,failDownloads=false;
  const started=new Promise<void>(resolve=>{catalogStarted=resolve;});
  let gate=Promise.resolve();
  globalThis.fetch=async input=>{
    const url=new URL(String(input),'https://example.test');
    if(url.pathname==='/api/catalog'){downloads++;catalogStarted();await gate;if(failDownloads)throw new Error('offline');return new Response(JSON.stringify(packCatalog(2027,1,[course],[professor])));}
    if(url.pathname==='/api/availability')return new Response(JSON.stringify({openIndexes:['12345'],checkedAt:new Date().toISOString()}));
    if(url.pathname.endsWith('/courses'))return new Response('[]');
    throw new Error('Unexpected request '+url.pathname);
  };
  try{
    const {searchCourses}=await vite.ssrLoadModule('/src/lib/courses.ts');
    const term={year:2027,code:1};
    gate=new Promise<void>(resolve=>{release=resolve;});
    const cancelled=new AbortController();
    const first=searchCourses({term,query:'biolgy'},cancelled.signal);
    const failure=assert.rejects(first,/cancel|abort/i);
    await started;
    cancelled.abort();await failure;
    const second=searchCourses({term,query:'biolgy',subjectCode:'119',availability:'open'},new AbortController().signal);
    release();const rows=await second;
    assert.deepEqual(rows.map((s:Section)=>s.index_number),['12345']);
    assert.equal(downloads,1);
    assert.equal((await searchCourses({term,query:'biolgy',subjectCode:'160'},new AbortController().signal)).length,0);
    failDownloads=true;
    await assert.rejects(searchCourses({term:{year:2027,code:9},query:'biolgy'},new AbortController().signal),/Couldn't load matching courses/,'A source failure must not masquerade as no typo matches');
  }finally{release?.();globalThis.fetch=originalFetch;await vite.close();}
});

test('reopened search restores recent public metadata through a brief outage; denied or corrupt storage falls back to the network',async()=>{
  const originalFetch=globalThis.fetch,originalNow=Date.now;
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'caches');
  const entries=new Map<string,Response>();
  const key=(input:string|Request)=>new URL(typeof input==='string'?input:input.url,'https://example.test').href;
  let downloads=0,seats=0,now=originalNow(),outage=false;
  Date.now=()=>now;
  const store={match:async(input:string|Request)=>entries.get(key(input))?.clone(),
    put:async(input:string|Request,response:Response)=>{entries.set(key(input),response.clone());},
    delete:async(input:string|Request)=>entries.delete(key(input)),keys:async()=>[...entries.keys()].map(url=>new Request(url))};
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>store}});
  globalThis.fetch=async input=>{
    const url=new URL(String(input),'https://example.test');
    if(outage) return new Response('Unavailable',{status:503});
    if(url.pathname==='/api/catalog'){downloads++;return new Response(JSON.stringify(packCatalog(2027,1,[course],[professor])));}
    if(url.pathname==='/api/availability'){seats++;return new Response(JSON.stringify({openIndexes:[],checkedAt:new Date(now).toISOString()}));}
    throw new Error('A restored catalog should not query '+url.pathname);
  };
  const servers:Awaited<ReturnType<typeof server>>[]=[];
  try{
    const open=async()=>{const vite=await server();servers.push(vite);return vite;};
    const first=await open();
    const {warmCatalogSnapshot}=await first.ssrLoadModule('/src/lib/catalogSnapshot.ts');
    await warmCatalogSnapshot({year:2027,code:1});
    // Read through the same asynchronous storage API after the background write.
    const storage=await first.ssrLoadModule('/src/lib/catalogStorage.ts');
    assert.ok(await storage.readStoredCatalog({year:2027,code:1}));
    const serialized=await entries.values().next().value!.clone().text();
    assert.doesNotMatch(serialized,/private_field|"open"|availabilityCheckedAt|test-key/);
    const second=await open();
    const restored=await second.ssrLoadModule('/src/lib/catalogSnapshot.ts');
    await restored.warmCatalogSnapshot({year:2027,code:1});assert.equal(downloads,1,'App reopen reuses the saved public catalog');
    const {searchCourses}=await second.ssrLoadModule('/src/lib/courses.ts');
    const rows=await searchCourses({term:{year:2027,code:1},query:'biolgy'},new AbortController().signal);
    assert.equal(rows.length,2);assert.ok(rows.every((s:Section)=>s.open===false));assert.equal(seats,1,'Saved data never claims old seats are still open');
    now+=5*60_000+1;
    outage=true;
    const term={year:2027,code:1};
    const offline=await open();
    const snapshot=await offline.ssrLoadModule('/src/lib/catalogSnapshot.ts');
    await assert.rejects(snapshot.warmCatalogSnapshot(term),/unavailable/);
    assert.equal(snapshot.usingSavedCatalog(term),true);
    assert.equal(snapshot.cachedSectionSnapshot(term).length,2);
    const offlineSearch=(await offline.ssrLoadModule('/src/lib/courses.ts')).searchCourses;
    const saved=await offlineSearch({term,query:'biolgy'},new AbortController().signal);
    assert.equal(saved.length,2);
    assert.ok(saved.every((s:Section)=>s.open===null));
    await assert.rejects(offlineSearch({term,query:'biolgy',availability:'closed'},new AbortController().signal),/verify seats/);
    now+=storage.FALLBACK_MS;
    assert.equal(snapshot.cachedSectionSnapshot(term),null);
    assert.equal(await storage.readStoredCatalog(term),null);
    outage=false;
    const third=await open();await(await third.ssrLoadModule('/src/lib/catalogSnapshot.ts')).warmCatalogSnapshot({year:2027,code:1});
    assert.equal(downloads,2,'Expired storage does not extend its own lifetime');
    entries.set(key('/api/catalog?year=2027&term=1'),new Response(JSON.stringify({expires:now+10000,body:{version:1,year:2027,code:1,builtAt:new Date(now).toISOString(),courses:[null],ratings:[]}})));
    const fourth=await open();await(await fourth.ssrLoadModule('/src/lib/catalogSnapshot.ts')).warmCatalogSnapshot({year:2027,code:1});assert.equal(downloads,3);
    Object.defineProperty(globalThis,'caches',{configurable:true,value:{open:async()=>{throw new Error('Storage denied');}}});
    const fifth=await open();await(await fifth.ssrLoadModule('/src/lib/catalogSnapshot.ts')).warmCatalogSnapshot({year:2027,code:1});assert.equal(downloads,4);
  }finally{globalThis.fetch=originalFetch;Date.now=originalNow;if(descriptor)Object.defineProperty(globalThis,'caches',descriptor);else Reflect.deleteProperty(globalThis,'caches');for(const vite of servers)await vite.close();}
});

test("top professors ranks beyond the first page and never reuses a cached seat", async () => {
  const vite = await server();
  const original = globalThis.fetch;
  const sections = Array.from({length: 30}, (_, i) => ({...course.sections[0], id:String(i),
    index_number:String(20000+i), section_number:String(i+10), instructors:i===29 ? ["Professor, Pat"] : []}));
  let open = ["20029"];
  globalThis.fetch = async input => {
    const path = new URL(String(input), "https://example.test").pathname;
    if (path === "/api/catalog") return Response.json(packCatalog(2027,1,[{...course,sections}],[professor]));
    if (path === "/api/availability") return Response.json({openIndexes:open,checkedAt:new Date().toISOString()});
    throw Error("Unexpected database request");
  };
  try {
    const { warmCatalogSnapshot } = await vite.ssrLoadModule("/src/lib/catalogSnapshot.ts");
    const { browseSections } = await vite.ssrLoadModule("/src/lib/courses.ts");
    const term = {year:2027,code:1}, signal = new AbortController().signal;
    await warmCatalogSnapshot(term);
    const first = await browseSections(term,signal,true);
    assert.equal(first.length,24);
    assert.equal(first[0].index_number,"20029");
    assert.equal(first[0].open,true);
    open = ["20001"];
    assert.equal((await browseSections(term,signal,true,"closed"))[0].index_number,"20029");
    assert.equal((await browseSections(term,signal,true,"open"))[0].index_number,"20001");
    assert.equal((await browseSections(term,signal,false))[0].index_number,"20000");
  } finally { globalThis.fetch = original; await vite.close(); }
});

test("matching cards render before a held seat feed, while availability filters wait and aborted searches stay cancelled", async () => {
  const vite = await server();
  const originalFetch = globalThis.fetch;
  let release!: () => void;
  let gate = Promise.resolve();
  let seatReads = 0;
  globalThis.fetch = async input => {
    const url = new URL(String(input), "https://example.test");
    if (url.pathname === "/api/catalog") return new Response(JSON.stringify(packCatalog(2027, 1, [course], [professor])));
    if (url.pathname === "/api/availability") {
      seatReads++;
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
      // Search ranks "BIOLOGY SEMINAR" (starts with "biology") ahead of "GENERAL BIOLOGY";
      // empty browse keeps the original tie-break order.
      assert.deepEqual(verified.map(section => section.open), browse ? [true, false] : [false, true]);
    }
    for (const availability of ["open", "closed"]) {
      let previews = 0;
      const sections = await searchCourses({ term, query: "biology", availability }, new AbortController().signal, () => { previews++; });
      assert.equal(previews, 0, "Availability-filtered results require fresh verification");
      assert.ok(sections.every((section: Section) => section.open === (availability === "open")));
    }
    const previousReads = seatReads;
    const filterOptions = { reuseRecentSeats: true };
    const filtered = await searchCourses({ term, query: "biology", availability: "closed" }, new AbortController().signal, undefined, undefined, filterOptions);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].open, false);
    const browsed = await browseSections(term, new AbortController().signal, true, "open", undefined, undefined, filterOptions);
    assert.equal(browsed.length, 1);
    assert.equal(browsed[0].open, true);
    assert.equal(seatReads, previousReads, "Rapid filter changes reuse a recent seat response");

    const detail = await getCourseSections("bio");
    assert.equal(seatReads, previousReads + 1, "Course details still make a fresh seat request");
    assert.deepEqual(detail.map((s: Section) => s.section_number), ["01", "02"], "Course details retain normal section order");
    assert.equal(detail[1].courses.course_string, "11:119:101", "Cached detail uses the exact section listing");
    assert.deepEqual(detail.map((s: Section) => s.open), [true, false], "Cached metadata still receives a new live seat check");
    const originalNow = Date.now;
    try {
      const future = originalNow() + 6_000;
      Date.now = () => future;
      await browseSections(term, new AbortController().signal, true, "closed", undefined, undefined, filterOptions);
      assert.equal(seatReads, previousReads + 2, "Older checks cannot satisfy a filter change");
    } finally { Date.now = originalNow; }
    const cancelled = new AbortController();
    cancelled.abort();
    let previews = 0;
    await assert.rejects(searchCourses({ term, query: "biology" }, cancelled.signal, () => { previews++; }));
    assert.equal(previews, 0);
  } finally { release?.(); globalThis.fetch = originalFetch; await vite.close(); }
});
