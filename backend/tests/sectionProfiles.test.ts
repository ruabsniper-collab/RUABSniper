import test from "node:test";
import assert from "node:assert/strict";
import { sectionRating, refreshProfiles } from "../../web/src/lib/sectionProfiles.js";
import { courseInstructors } from "../../web/src/lib/courseInstructors.js";
import type { Section } from "../../web/src/types/db.js";

test("recover Spring chemistry and math profiles only for the right listings", () => {
  for (const [name, code, full, id] of [
    ["LANGOWSKI", "01:160:162", "LANGOWSKI, BRYAN", "1837364"],
    ["PETERSON", "01:640:152", "PETERSON, STEPHEN", "810814"],
    ["PETERSON", "01:640:250", "PETERSON, STEPHEN", "810814"]
  ]) {
    const section = { term_year: 2027, term_code: 1, instructors: [name] } as Section;
    assert.deepEqual(courseInstructors(section, code), [full]);
    assert.equal(refreshProfiles.get(full.toLowerCase()), id);
    const saved = sectionRating(2027, 1, code, full)!;
    assert.equal(saved.profile_url, "https://www.ratemyprofessors.com/professor/" + id);
    assert.equal(sectionRating(2027, 1, code, full, {...saved, num_ratings: 999})?.num_ratings, 999);
    assert.equal(sectionRating(2027, 1, code, full, {...saved, rmp_legacy_id: "123"})?.rmp_legacy_id, id);
    assert.equal(sectionRating(2027, 1, "19:910:001", name), null);
    assert.equal(sectionRating(2027, 9, code, name), null);
    assert.equal(sectionRating(2027, 1, code, name + ", ANDY"), null);
  }
});
