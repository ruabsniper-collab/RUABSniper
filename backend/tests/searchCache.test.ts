import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { CatalogSnapshot } from "../../web/server/catalogSnapshot.js";
import type { SectionWithCourse } from "../../web/src/types/db.js";

const term = { year: 2027, code: 1 };
const signal = () => new AbortController().signal;
const indexes = (rows: SectionWithCourse[]) => rows.map(s => s.index_number);

function snapshot(title: string): CatalogSnapshot {
  const time = { start: "1020", end: "1140", room: null, building: null, campus: "BUSCH" };
  return {
    ...term, version: 2, builtAt: new Date().toISOString(), ratings: [],
    courses: [["orgo", "160", "Chemistry", "307", "01:160:307", title, 4, ["NS"], null, [
      ["s1", "13913", "04", [], [{ ...time, day: "M" }], null],
      ["s2", "13916", "07", [], [{ ...time, day: "F" }], null],
    ]]],
  };
}

async function openFixture() {
  const require = createRequire(new URL("../../web/package.json", import.meta.url));
  const { createServer } = await import(pathToFileURL(require.resolve("vite")).href);
  const vite = await createServer({ root: fileURLToPath(new URL("../../web/", import.meta.url)), logLevel: "error",
    server: { middlewareMode: true, hmr: false, ws: false }, define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://example.test"),
      "import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("test"),
    } });
  const original = globalThis.fetch;
  const state = { catalog: snapshot("Organic Chemistry"), open: ["13913"], offline: false,
    catalogReads: 0, seatReads: 0, unexpectedReads: 0, hold: Promise.resolve() };
  globalThis.fetch = async input => {
    const { pathname } = new URL(String(input), "https://example.test");
    if (pathname === "/api/catalog") {
      state.catalogReads++;
      await state.hold;
      return Response.json(state.catalog);
    }
    if (pathname === "/api/availability") {
      state.seatReads++;
      return state.offline ? new Response("", { status: 503 }) :
        Response.json({ openIndexes: state.open, checkedAt: new Date().toISOString() });
    }
    state.unexpectedReads++;
    throw new Error("Unexpected request " + pathname);
  };
  const close = async () => { globalThis.fetch = original; await vite.close(); };
  try {
    const { warmCatalogSnapshot } = await vite.ssrLoadModule("/src/lib/catalogSnapshot.ts");
    const { searchCourses, browseSections } = await vite.ssrLoadModule("/src/lib/courses.ts");
    return { vite, state, close, warmCatalogSnapshot, searchCourses, browseSections };
  } catch (error) { await close(); throw error; }
}

test("identical warm searches recheck seats and never cache a live preview, outage, or old catalog", async () => {
  const { state, close, warmCatalogSnapshot, searchCourses, browseSections } = await openFixture();
  try {
    await warmCatalogSnapshot(term);
    const filters = { term, query: "organic", sortByRating: true };
    let previews = 0;
    const run = (availability = "all") => searchCourses({ ...filters, availability }, signal(), (rows: SectionWithCourse[]) => {
      previews++;
      assert.equal(availability, "all");
      assert.ok(rows.every(s => s.open === null && s.availabilityCheckedAt === null));
    });
    assert.deepEqual(indexes(await run("open")), ["13913"]);
    const previous = await run();
    state.open = ["13916"];
    assert.deepEqual(indexes(await run("open")), ["13916"]);
    assert.deepEqual(indexes(await run("closed")), ["13913"]);
    assert.deepEqual((await run()).map((r: SectionWithCourse) => r.open), [false, true]);
    assert.deepEqual(previous.map((r: SectionWithCourse) => r.open), [true, false]);
    state.offline = true;
    assert.ok((await run()).every((r: SectionWithCourse) => r.open === null));
    await assert.rejects(run("open"), /verify seats/);
    await assert.rejects(run("closed"), /verify seats/);
    assert.equal(previews, 3);
    assert.equal(state.seatReads, 8);
    assert.equal(state.catalogReads, 1);
    state.offline = false;
    state.open = ["13913"];
    assert.deepEqual(indexes(await run("open")), ["13913"]);
    assert.deepEqual(indexes(await browseSections(term, signal(), true, "open")), ["13913"]);
    state.open = ["13916"];
    assert.deepEqual(indexes(await browseSections(term, signal(), true, "open")), ["13916"]);
    state.catalog = snapshot("Organic Chemistry I");
    await warmCatalogSnapshot(term, true);
    assert.equal((await run())[0].courses.title, "Organic Chemistry I");
    assert.equal(state.catalogReads, 2);
    assert.equal(state.unexpectedReads, 0);
  } finally { await close(); }
});

test("a canceled search cannot cancel shared warming, and cached matches honor edits to the same schedule", async () => {
  const { state, close, warmCatalogSnapshot, searchCourses } = await openFixture();
  let release!: () => void;
  state.hold = new Promise(resolve => { release = resolve; });
  try {
    const loading = warmCatalogSnapshot(term);
    const canceled = new AbortController();
    const stale = searchCourses({ term, query: "organic" }, canceled.signal, () => assert.fail("Canceled preview"));
    canceled.abort();
    await assert.rejects(stale, { name: "AbortError" });
    const mySchedule = [{ id: "1", label: "Lab", day: "M", start: "1030", end: "1200" }];
    const run = () => searchCourses({ term, query: "organic", hideScheduleConflicts: true, mySchedule }, signal());
    const next = run();
    release();
    await loading;
    assert.deepEqual(indexes(await next), ["13916"]);
    mySchedule[0].day = "F";
    assert.deepEqual(indexes(await run()), ["13913"]);
    assert.deepEqual(indexes(await searchCourses({ term, query: "organic", days: ["F"] }, signal())), ["13916"]);
    assert.deepEqual(indexes(await searchCourses({ term, query: "13913", days: ["F"] }, signal())), []);
    assert.equal(state.catalogReads, 1);
    assert.equal(state.unexpectedReads, 0);
  } finally { release(); await close(); }
});

test("batch changes recheck availability, bound writes, skip duplicates and remove only this device's selected IDs", async () => {
  const { vite, state, close } = await openFixture();
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const fixtureFetch = globalThis.fetch;
  const batches: number[] = [];
  const deletes: string[] = [];
  const seen = new Set(["13913"]);
  try {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {getItem: () => "local-device"} });
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), "https://example.test");
      if (url.pathname !== "/rest/v1/watches") return fixtureFetch(input, init);
      if (init?.method === "DELETE") {
        assert.equal(url.searchParams.get("device_id"), "eq.local-device");
        deletes.push(url.searchParams.get("id")!);
        return new Response(null, {status:204});
      }
      assert.equal(init?.method, "POST");
      assert.match(new Headers(init?.headers).get("prefer") ?? "", /resolution=ignore-duplicates/);
      const batch = JSON.parse(String(init?.body));
      batches.push(batch.length);
      const added = [];
      for (const row of batch) {
        assert.equal(row.device_id, "local-device");
        if (seen.has(row.index_number)) continue;
        seen.add(row.index_number);
        added.push({index_number:row.index_number});
      }
      return Response.json(added, {status:201});
    };
    const {addMatchingWatches,removeMatchingWatches}=await vite.ssrLoadModule("/src/lib/watches.ts");
    const ids = Array.from({length:205},(_,i)=>String(13913+i));
    assert.equal((await addMatchingWatches(term,ids,"all")).added.length,204);
    assert.deepEqual(batches,[100,100,5]);
    assert.deepEqual(await addMatchingWatches(term,ids,"open"), {added:[],skipped:204});
    assert.equal(state.seatReads,2);
    state.offline = true;
    await assert.rejects(addMatchingWatches(term,ids,"closed"),/verify seats/);
    assert.deepEqual(batches,[100,100,5,1]);
    await removeMatchingWatches([...ids.map(id=>({id,device_id:"local-device"})),{id:"other",device_id:"someone-else"}]);
    assert.equal(deletes.length,3);
    assert.ok(deletes.every(filter=>filter.startsWith("in.(") && !filter.includes("other")));
  } finally {
    if(storage) Object.defineProperty(globalThis,"localStorage",storage);
    else Reflect.deleteProperty(globalThis,"localStorage");
    await close();
  }
});
