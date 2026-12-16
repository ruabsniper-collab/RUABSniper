import type { SectionWithCourse } from "../types/db";
import type { WatchedSection } from "./courses";
import type { Term } from "./term";
import type { AvailabilityFilter } from "./availability";

export function groupByCourse<T>(rows: T[], sectionOf: (row: T) => SectionWithCourse | null) {
  const groups = new Map<string, { key: string; first: SectionWithCourse | null; rows: T[]; open: number; unknown: number }>();
  for (const row of rows) {
    const s = sectionOf(row);
    // Listing overrides can share a course_id. Separate those and never combine semesters.
    const key = s ? JSON.stringify([s.term_year, s.term_code, s.course_id, s.courses.course_string, s.courses.title])
      : "missing-" + groups.size;
    let group = groups.get(key);
    if (!group) {
      group = { key, first: s, rows: [], open: 0, unknown: 0 };
      groups.set(key, group);
    }
    group.rows.push(row);
    if (s?.open === true) group.open++;
    if (s?.open == null) group.unknown++;
  }
  return [...groups.values()];
}

export function groupSnipes(rows: WatchedSection[]) {
  return groupByCourse(rows, row => row.section);
}

export function newMatches(sections: SectionWithCourse[], existing: ReadonlyMap<string, string>, term: Term) {
  const seen = new Set<string>();
  return sections.filter(s => {
    if (s.term_year !== term.year || s.term_code !== term.code || existing.has(s.index_number) || seen.has(s.index_number)) return false;
    seen.add(s.index_number);
    return true;
  });
}

export function bulkRows(term: Term, device: string, indexes: string[], availability: AvailabilityFilter,
  openIndexes: Set<string>, now: string) {
  return [...new Set(indexes)].flatMap(index_number => {
    const open = openIndexes.has(index_number);
    if (availability !== "all" && open !== (availability === "open")) return [];
    return [{ device_id: device, term_year: term.year, term_code: term.code, index_number,
      last_status: open, notified_at: open ? now : null }];
  });
}
