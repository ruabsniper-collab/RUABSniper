import test from "node:test";
import assert from "node:assert/strict";
import { byProfessor, gradeRoster } from "../../web/src/lib/courseDetail.js";

test("RMP order favors higher scores then sample size with unrated sections last", () => {
  const row = (section_number: string, avg_rating: number | null, num_ratings: number) =>
    ({ section_number, professorRating: { avg_rating, num_ratings } });
  const rows = [row("1", 5, 0), row("2", 4, 20), row("3", 4, 30), row("4", 5, 2), row("10", null, 0)];
  assert.deepEqual([...rows].reverse().sort(byProfessor).map(r => r.section_number), ["4","3","2","1","10"]);
});

test("keep ambiguous surnames separate and archived instructors accessible", () => {
  const names = ["SHAH", "SHAH, MANAN", "DOE, JANE"];
  const roster = [["Shah, Rajiv"], ["DOE,JANE"], ["DOE, JANE"]];
  const current = gradeRoster(names, roster, false);
  assert.deepEqual(current.individual, ["DOE, JANE"]);
  assert.deepEqual(current.surnames, ["SHAH"]);
  assert.deepEqual(current.missing, ["SHAH, RAJIV"]);
  assert.deepEqual(gradeRoster(names, roster, true).individual, names.slice(1));
  assert.deepEqual(gradeRoster(names, [], false).matches, []);
  const partial = gradeRoster(names, [["SHAH"]], false);
  assert.deepEqual(partial.possible, ["SHAH, MANAN"]);
  assert.deepEqual(partial.individual, []);
});

test("shared grades require the same team in a single section", () => {
  const team = ["A, ONE + B, TWO"];
  assert.deepEqual(gradeRoster(team, [["B, TWO", "A, ONE"]], false).teams, team);
  assert.deepEqual(gradeRoster(team, [["B, TWO"], ["A, ONE"]], false).teams, []);
});
