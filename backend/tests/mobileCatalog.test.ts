import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { meetingLines } from "../../web/src/lib/meetingDisplay.js";
import { getAvailability } from "../../web/src/lib/availability.js";
import { loadInstructors } from "../../web/src/lib/instructorHistory.js";
import { sectionRating, refreshProfiles } from "../../web/src/lib/sectionProfiles.js";
import { courseInstructors } from "../../web/src/lib/courseInstructors.js";
import type { Section } from "../../web/src/types/db.js";

test("Spring ratings resolve to the reviewed profile for each listed course only", () => {
  const rows = JSON.parse(readFileSync(new URL("../../web/src/data/spring-faculty.json", import.meta.url), "utf8"));
  const seen = new Set<string>();
  for (const [key, first, , id, , count, , , , listings] of rows) {
    const full = key.split(",")[0] + ", " + first.toLowerCase();
    assert.equal(refreshProfiles.get(full), id, full);
    assert.ok(count > 0);
    for (const [code, evidence] of Object.entries(listings)) {
      const pair = code + "|" + key;
      assert.ok(!seen.has(pair), pair);
      seen.add(pair);
      assert.ok(evidence);
      const raw = { term_year: 2027, term_code: 1, instructors: [key.toUpperCase()] } as Section;
      const [name] = courseInstructors(raw, code);
      assert.equal(name, full.toUpperCase(), pair);
      const rating = sectionRating(2027, 1, code, name);
      assert.equal(rating?.rmp_legacy_id, id, pair);
      assert.equal(sectionRating(2027, 1, code, key, { ...rating!, rmp_legacy_id: "99999999" })?.rmp_legacy_id, id);
      assert.equal(sectionRating(2027, 1, "00:000:000", key), null);
      if (key.includes(",")) assert.equal(sectionRating(2027, 1, code, key.split(",")[0]), null);
      assert.equal(sectionRating(2027, 9, code, name), null);
      assert.equal(sectionRating(2026, 1, code, name), null);
    }
  }
  assert.ok(seen.size >= 223);
});

test("meeting summaries keep separate rooms, combine weekdays and show missing times", () => {
  const m = { day: "T", start: "1020", end: "1140", campus: "DOUGLAS/COOK", building: "RAB", room: "001" };
  const rows = meetingLines([m, { ...m, day: "F" }, { ...m, day: "H", room: "002" }]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { days: "Tue / Fri", time: "10:20 AM – 11:40 AM", campus: "Douglass/Cook · RAB-001" });
  assert.equal(rows[1].campus, "Douglass/Cook · RAB-002");
  assert.equal(meetingLines([{ ...m, end: null }])[0].time, "Time TBA");
  assert.equal(meetingLines([{ day: null, start: null, end: null, campus: "ONLINE", building: "", room: "" }])[0].time, "Asynchronous");
});

test("only simultaneous seat reads for the same term share a request", async t => {
  const spring = { year: 2027, code: 1 };
  const first = new AbortController();
  const stub = t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    await Promise.resolve();
    options.signal?.throwIfAborted();
    return Response.json({ checkedAt: new Date().toISOString(), openIndexes: url.endsWith("term=1") ? ["13913"] : [] });
  });
  const cancelled = getAvailability(spring, first.signal);
  const joined = getAvailability(spring, new AbortController().signal);
  const other = getAvailability({ ...spring, code: 9 });
  first.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.ok((await joined).openIndexes.has("13913"));
  assert.equal((await other).openIndexes.size, 0);
  assert.equal(stub.mock.calls.length, 2);
  await getAvailability(spring);
  assert.equal(stub.mock.calls.length, 3);
  const lone = new AbortController();
  const old = getAvailability(spring, lone.signal);
  lone.abort();
  const fresh = getAvailability(spring);
  await assert.rejects(old, { name: "AbortError" });
  assert.ok((await fresh).openIndexes.has("13913"));
  assert.equal(stub.mock.calls.length, 5);
});

test("instructor history retries after failure and shares one subject file across pages", async t => {
  let reads = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++reads === 1) return new Response(null, { status: 503 });
    return Response.json({ "01:640:152": { Smith: { "2026-1": [8,2,4,1,0,0,0] } } });
  });
  const signal = new AbortController().signal;
  await assert.rejects(loadInstructors("01:640:152", signal));
  const controller = new AbortController();
  const first = loadInstructors("01:640:151", controller.signal);
  const second = loadInstructors("01:640:152", signal);
  controller.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal((await second).Smith[0].year, 2026);
  assert.deepEqual(await loadInstructors("01:640:151", signal), {});
  assert.equal(reads, 2);
});
