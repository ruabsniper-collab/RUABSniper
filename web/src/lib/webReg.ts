import type { Term } from "./term";

/** Rutgers' own registration links use term code + year, e.g. 12027 for Spring 2027. */
export function buildWebRegUrl(index: string, term?: Term | null): string | null {
  if (!/^\d{4,6}$/.test(index) || !term || !Number.isInteger(term.year) || term.year < 1000 || term.year > 9999 ||
      ![0, 1, 7, 9].includes(term.code)) return null;
  const url = new URL("https://sims.rutgers.edu/webreg/editSchedule.htm");
  url.searchParams.set("login", "cas");
  url.searchParams.set("semesterSelection", `${term.code}${term.year}`);
  url.searchParams.set("indexList", index);
  return url.href;
}
