import type { WatchedSection } from "./courses";
import { termKey, termLabel } from "./term";

export type SnipeStatus = "all" | "open" | "closed" | "unknown";
export type SnipeSort = "recent" | "title" | "rating";

export function watchTerm({ watch }: WatchedSection) {
  return { year: watch.term_year, code: watch.term_code };
}

// Match the expiry on individual SectionRow cards. An old or absent response
// must not contribute to Open now, the badge dot, or the Closed filter.
export function verifiedSnipes(watched: WatchedSection[], now: number) {
  let nextExpiry = Infinity;
  let open = 0;
  const rows = watched.map(row => {
    const { section } = row;
    if (section?.open == null) return row;
    const deadline = Date.parse(section.availabilityCheckedAt ?? "") + 45_000;
    if (!(deadline > now)) return { ...row, section: { ...section, open: null, availabilityCheckedAt: null } };
    nextExpiry = Math.min(nextExpiry, deadline);
    if (section.open) open++;
    return row;
  });
  return { rows, nextExpiry, open };
}

function normalize(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/['’.]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function indexSnipes(rows: WatchedSection[]) {
  const semesters = new Map<string, string>();
  const indexed = rows.map(row => {
    const term = watchTerm(row);
    const key = termKey(term), semester = termLabel(term);
    semesters.set(key, semester);
    const { section, watch } = row;
    const course = section?.courses;
    const text = normalize([semester, watch.index_number, course?.title, course?.subject_code, course?.subject_description,
      course?.course_number, course?.course_string, section?.section_number, ...(section?.instructors ?? [])].join(" "));
    const compact = [course?.subject_code, course?.course_number].join("");
    const code = normalize(course?.course_string ?? "").replaceAll(" ", "");
    return { row, key, text, compact: `${compact} ${code}` };
  });
  return { semesters, indexed };
}

export function filterSnipes(input: ReturnType<typeof indexSnipes>, query: string, semester: string,
  status: SnipeStatus, sort: SnipeSort) {
  const tokens = normalize(query).split(" ").filter(Boolean);
  const counts = { all: 0, open: 0, closed: 0, unknown: 0 };
  const rows: WatchedSection[] = [];
  for (const { row, key, text, compact } of input.indexed) {
    if (input.semesters.has(semester) && semester !== key) continue;
    if (!tokens.every(token => text.includes(token) || compact.includes(token))) continue;
    const availability = row.section?.open == null ? "unknown" : row.section.open ? "open" : "closed";
    counts.all++;
    counts[availability]++;
    if (status === "all" || status === availability) rows.push(row);
  }
  if (sort !== "recent") {
    rows.sort((a, b) => {
      if (sort === "rating") {
        const score = (b.section?.professorRating?.avg_rating ?? 0) - (a.section?.professorRating?.avg_rating ?? 0);
        if (score) return score;
      }
      if (!a.section || !b.section) return Number(!!b.section) - Number(!!a.section);
      return a.section.courses.title.localeCompare(b.section.courses.title)
        || a.section.section_number.localeCompare(b.section.section_number, "en", { numeric: true });
    });
  }
  return { rows, counts };
}
