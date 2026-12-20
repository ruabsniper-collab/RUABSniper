import assert from "node:assert/strict";
import test from "node:test";
import { CAMPUS_VALUES, normalizeCampusName } from "../../web/src/lib/campus.js";

test("the agenda and week view recognize both orders of Cook and Douglass", () => {
  for (const name of ["Cook/Douglass", "DOUGLAS/COOK", "Cook Doug", "C/D"]) {
    assert.equal(normalizeCampusName(name), CAMPUS_VALUES.DOUGLASS_COOK);
  }
  assert.equal(normalizeCampusName("College Ave"), CAMPUS_VALUES.COLLEGE_AVENUE);
  assert.equal(normalizeCampusName("Cookery"), null);
});
import {
  addScheduleBlocks, checkConflict, courseKeyFromLabel, createSchedule, deleteSchedule, editScheduleBlock, getActiveSchedule, getScheduleById,
  removeScheduleBlock, restoreDeletedSchedule, restoreScheduleBlock, sameMeeting, scheduleBlocksByDay,
} from "../../web/src/lib/schedule.js";
import { parseScheduleImage, parseScheduleText } from "../../web/src/lib/scheduleOcr.js";
import { toImportRow } from "../../web/src/lib/scheduleImport.js";
import type { MeetingTime } from "../../web/src/types/db.js";

const meeting = { id: "bio", label: "Biology", day: "M", start: "1020", end: "1140" };

test("unreadable saved classes survive a failed load or migration", () => {
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  } });
  try {
    for (const key of ["ruabsniper:scheduleSets", "ruabsniper:mySchedule"]) {
      for (const raw of ["[", "null", "[{}]"]) {
        store.clear();
        store.set(key, raw);
        assert.throws(() => getActiveSchedule());
        assert.deepEqual([...store], [[key, raw]]);
      }
    }
    store.set("ruabsniper:mySchedule", JSON.stringify([meeting]));
    assert.deepEqual(getActiveSchedule().blocks, [meeting]);
    assert.ok(!store.has("ruabsniper:mySchedule"));
  } finally {
    if (oldStorage) Object.defineProperty(globalThis, "localStorage", oldStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("explicit course codes allow a replacement section, without guessing from a class name", () => {
  assert.equal(courseKeyFromLabel("Calculus II (01:640:152)"), "640:152");
  assert.equal(courseKeyFromLabel("640:152"), "640:152");
  assert.equal(courseKeyFromLabel("Calculus 152"), undefined);
  assert.equal(courseKeyFromLabel("011:640:152"), undefined);
  const courseKey = courseKeyFromLabel("01:640:152 Calculus II");
  const section = { day: "M", start: "1100", end: "1200" } as MeetingTime;
  assert.equal(checkConflict([section], [{ ...meeting, courseKey }], "640:152"), false);
  assert.equal(checkConflict([section], [{ ...meeting, courseKey }], "640:151"), true);
});

test("synchronous online classes conflict on overlap, never on a bus ride", () => {
  const next = { day: "M", start: "1150", end: "1310", campus: "BUSCH" } as MeetingTime;
  const online = { ...meeting, campus: "ONLINE" };
  assert.equal(checkConflict([next], [online], undefined, 30), false);
  assert.equal(checkConflict([{ ...next, start: "1130" }], [online], undefined, 30), true);
  assert.equal(checkConflict([next], [{ ...meeting, campus: "LIVINGSTON" }], undefined, 30), true);
});

test("the agenda orders weekdays and times without mutating saved order", () => {
  const blocks = [{ ...meeting, id: "fri", day: "F" }, { ...meeting, id: "later", start: "1100" },
    { ...meeting, id: "thu", day: "H" }, meeting];
  const days = scheduleBlocksByDay(blocks);
  assert.deepEqual([...days.keys()], ["M", "H", "F"]);
  assert.deepEqual(days.get("M")?.map(row => row.id), ["bio", "later"]);
  assert.equal(blocks[0].id, "fri");
});

test("manual and imported meetings deduplicate with normalized labels but preserve distinct course codes", () => {
  assert.ok(sameMeeting({ ...meeting, label: " Intro  to   Art " }, { ...meeting, label: "intro to art" }));
  assert.ok(!sameMeeting({ ...meeting, courseKey: "119:115" }, { ...meeting, courseKey: "119:116" }));
  assert.ok(!sameMeeting(meeting, { ...meeting, day: "F" }));
});

test("switching the active schedule never redirects a save, edit or undo into the wrong schedule", () => {
  const store = new Map<string,string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value),
  } });
  try {
    const first = getActiveSchedule();
    const [added] = addScheduleBlocks([meeting], first.id);
    const second = createSchedule("Sam");
    editScheduleBlock(first.id, added.id, { ...meeting, label: "Chemistry" });
    const edited = getScheduleById(first.id).blocks[0];
    assert.equal(edited.label, "Chemistry");
    assert.equal(edited.id, added.id);
    removeScheduleBlock(edited.id, first.id);
    restoreScheduleBlock(first.id, edited);
    restoreScheduleBlock(first.id, edited);
    assert.deepEqual(getActiveSchedule().blocks, []);
    assert.deepEqual(getScheduleById(first.id).blocks, [edited]);
    const deleted = getScheduleById(first.id);
    deleteSchedule(first.id);
    assert.throws(() => addScheduleBlocks([meeting], first.id));
    addScheduleBlocks([meeting], second.id);
    restoreDeletedSchedule(deleted, 0);
    assert.equal(getScheduleById(second.id).blocks.length, 1);
    assert.deepEqual(getActiveSchedule().blocks, [edited]);
    deleteSchedule(second.id);
    const [replacement] = deleteSchedule(first.id);
    addScheduleBlocks([meeting], replacement.id);
    restoreDeletedSchedule(deleted, 0, replacement);
    assert.equal(getScheduleById(replacement.id).blocks.length, 1);
  } finally { Reflect.deleteProperty(globalThis, "localStorage"); }
});

test("pasted schedules preserve title before or after day and time", () => {
  for (const line of ["Mon/Wed Biology 9 AM–10 AM", "Mon/Wed 9 AM–10 AM Biology",
    "9 AM–10 AM Mon/Wed Biology", "Biology Mon/Wed 9 AM–10 AM"]) {
    const rows = parseScheduleText(line);
    assert.deepEqual(rows.map(r => [r.day, r.label]), [["M", "Biology"], ["W", "Biology"]], line);
  }
});

test("an unreadable interior calendar header gets a separate column and requires confirmation", () => {
  const line = (text: string, left: number, top: number) => ({ text, left, top, width: 100, height: 12 });
  const rows = parseScheduleImage({ text: "", lines: [
    line("Monday", 0, 0), line("Wednesday", 300, 0), line("Thursday", 450, 0),
    line("9:00 AM–10:00 AM", 0, 100), line("9:00 AM–10:00 AM", 150, 100),
    line("BIOLOGY", 0, 120), line("LAB", 150, 120), line("01:119:115", 0, 140), line("01:119:117", 150, 140),
  ] });
  assert.deepEqual(rows.map(r => [r.day, r.label, toImportRow(r).included]), [["M", "BIOLOGY", true], ["T", "LAB", false]]);
});
