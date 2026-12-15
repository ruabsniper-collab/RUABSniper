import { test } from "node:test";
import assert from "node:assert/strict";
import { filterSnipes, indexSnipes, verifiedSnipes } from "../../web/src/lib/snipeList.js";
import type { WatchedSection } from "../../web/src/lib/courses.js";
import { createPushSetup } from "../../web/src/lib/pushSetup.js";

const checked = Date.parse("2026-12-14T16:30:00Z");
function row(index: string, open: boolean | null, instructor: string, title: string, year: number, rating: number | null) {
  return {
    watch: { id: index, index_number: index, term_year: year, term_code: 1 },
    section: {
      section_number: "1", open, availabilityCheckedAt: new Date(checked).toISOString(),
      courses: { title, course_string: "01:640:152", subject_code: "640", course_number: "152" },
      instructors: [instructor], professorRating: rating ? { avg_rating: rating } : null,
    },
  } as unknown as WatchedSection;
}

const rows = [
  row("18415", false, "Miró, Elena", "Calculus", 2027, 3.9),
  row("14218", true, "O’Halloran, Roger", "Algebra", 2027, 4.5),
  row("00010", null, "Smith", "Independent Study", 2026, null),
  { ...row("00111", false, "", "", 2026, null), section: null },
];
const index = indexSnipes(rows);

test("combined snipe search normalizes professor names, course codes, index and semester", () => {
  const search = (query: string) => filterSnipes(index, query, "", "all", "recent").rows;
  assert.deepEqual(search("640152 MIRO"), [rows[0]]);
  assert.deepEqual(search("Spring 2027 O'Halloran"), [rows[1]]);
  assert.deepEqual(search("00111"), [rows[3]]);
  assert.deepEqual(search("notfound"), []);
});

test("unknown and missing sections never inflate open or closed counts", () => {
  const result = filterSnipes(index, "", "", "closed", "recent");
  assert.deepEqual(result.counts, { all: 4, open: 1, closed: 1, unknown: 2 });
  assert.deepEqual(result.rows, [rows[0]]);
  assert.deepEqual(filterSnipes(index, "", "2026-1", "unknown", "recent").rows, rows.slice(2));
  assert.deepEqual(filterSnipes(index, "", "2027-1", "open", "recent").rows, [rows[1]]);
  assert.deepEqual(filterSnipes(index, "", "2020-1", "all", "recent").rows, rows);
});

test("sorted views do not mutate the original newest-first list", () => {
  for (const sort of ["title", "rating"] as const) {
    const result = filterSnipes(index, "", "", "all", sort);
    assert.deepEqual(result.rows.map(r => r.watch.index_number), ["14218","18415","00010","00111"]);
  }
  assert.deepEqual(filterSnipes(index, "", "", "all", "recent").rows, rows);
});

test("counts and statuses expire with row availability even when a refresh stalls", () => {
  const fresh = verifiedSnipes(rows, checked + 44_999);
  assert.equal(fresh.nextExpiry, checked + 45_000);
  assert.equal(fresh.open, 1);
  const stale = verifiedSnipes(rows, checked + 45_000);
  assert.equal(stale.open, 0);
  assert.equal(stale.nextExpiry, Infinity);
  assert.ok(stale.rows.every(r => r.section?.open == null));
  assert.equal(rows[1].section?.open, true);
  const invalid = { ...rows[1], section: { ...rows[1].section!, availabilityCheckedAt: "bad" } };
  assert.equal(verifiedSnipes([invalid], checked).open, 0);
});

test("interrupted setup prompts retry without replacing a valid push subscription", () => {
  const values = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  });
  createPushSetup(storage).set("saving");
  const next = createPushSetup(storage);
  assert.equal(next.needsRepair(), true);
  assert.equal(next.shouldRotate(), false);
  next.set("expired");
  assert.equal(next.shouldRotate(), true);
  next.set(null);
  assert.equal(next.needsRepair(), false);
  assert.equal(values.size, 0);
});

test("explicit opt-out is respected if storage is blocked", () => {
  const setup = createPushSetup(() => { throw new Error("denied"); });
  setup.set("disabled");
  assert.equal(setup.optedOut(), true);
  assert.equal(setup.needsRepair(), false);
  setup.set(null);
  assert.equal(setup.optedOut(), false);
});

test("readable but full storage can't overwrite the current setup preference", () => {
  const setup = createPushSetup(() => ({
    getItem: () => "expired",
    setItem: () => { throw new Error("full"); },
    removeItem: () => { throw new Error("read-only"); },
  }));
  assert.equal(setup.shouldRotate(), true);
  setup.set("saving");
  assert.equal(setup.needsRepair(), true);
  assert.equal(setup.shouldRotate(), false);
  setup.set(null);
  assert.equal(setup.needsRepair(), false);
  setup.set("disabled");
  assert.equal(setup.optedOut(), true);
});
