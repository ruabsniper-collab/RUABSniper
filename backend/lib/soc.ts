// Client for Rutgers' public (undocumented) Schedule of Classes API.
//
// This is the same API community tools like anitejb/lightning and
// pradhyumk/rutgers-course-sniper poll for open-seat notifications. It has
// no official docs and no key — treat field names as best-effort and lean
// on the `raw` column (see migrations/0001_init.sql) rather than assuming
// every field below is guaranteed to exist forever.

import type { Term } from "./term.js";
import { retryAfterDelay } from "./pollTiming.js";

export class SocFeedError extends Error {
  readonly retryAfterMs: number;
  constructor(message: string, retryAfter: string | null) {
    super(message);
    this.retryAfterMs = retryAfterDelay(retryAfter);
  }
}

// Canonical Rutgers host — avoids a 302 redirect from sis.rutgers.edu on every poll.
const BASE = "https://classes.rutgers.edu/soc/api";

export type SocMeetingTime = {
  meetingDay?: string; // M/T/W/H/F/S/U
  // NOTE: `startTime`/`endTime` are 12-hour with a separate `pmCode` flag —
  // easy to misread as 24-hour and get conflict math wrong. Use the
  // `*Military` fields (confirmed 24h, e.g. "1550" = 3:50 PM) instead.
  startTimeMilitary?: string;
  endTimeMilitary?: string;
  campusName?: string;
  buildingCode?: string;
  roomNumber?: string;
};

export type SocSection = {
  number?: string;
  index: string;
  openStatus?: boolean;
  instructorsText?: string;
  instructors?: { name?: string }[];
  commentsText?: string;
  meetingTimes?: SocMeetingTime[];
  [key: string]: unknown;
};

export type SocCourse = {
  title: string;
  courseNumber: string;
  subject: string;
  subjectDescription?: string;
  credits?: number | string;
  coreCodes?: { coreCode?: string; coreCodeDescription?: string }[];
  sections?: SocSection[];
  [key: string]: unknown;
};

/** Splits a possibly-multi-instructor SOC string/array into individual "Last, First" names. */
export function parseInstructorNames(section: SocSection): string[] {
  if (Array.isArray(section.instructors) && section.instructors.length > 0) {
    return section.instructors
      .map((i) => i.name?.trim())
      .filter((n): n is string => Boolean(n));
  }
  if (section.instructorsText) {
    return section.instructorsText
      .split(/;|\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export async function fetchCourses(term: Term, campus = "NB"): Promise<SocCourse[]> {
  const url = `${BASE}/courses.json?year=${term.year}&term=${term.code}&campus=${campus}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "ruabsniper/0.1 (personal course tracker)" },
  });
  if (!res.ok) {
    throw new Error(`SOC courses.json ${res.status} ${res.statusText} (${url})`);
  }
  return (await res.json()) as SocCourse[];
}

/**
 * Lighter-weight endpoint that returns only sections with open seats.
 * Used by the poller instead of the full courses.json to keep each run fast.
 */
export async function fetchOpenIndexes(term: Term, campus = "NB", signal?: AbortSignal, timeoutMs = 10_000, decoder?: OpenFeedDecoder): Promise<ReadonlySet<string>> {
  const url = `${BASE}/openSections.json?year=${term.year}&term=${term.code}&campus=${campus}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "ruabsniper/0.1 (personal course tracker)" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new SocFeedError(`SOC openSections.json ${res.status} ${res.statusText} (${url})`, res.headers.get("retry-after"));
  }
  if (decoder) return decoder.decode(url, await res.text());
  return validatedIndexes(await res.json());
}

function validatedIndexes(data: unknown): Set<string> {
  // openSections.json returns a flat array of index-number strings/numbers.
  if (!Array.isArray(data)) {
    throw new Error("Invalid Rutgers open-seat response");
  }
  const open = new Set<string>();
  for (let i = 0; i < data.length; i++) {
    const index = String(data[i]);
    if (!/^[0-9]{1,6}$/.test(index)) {
      throw new Error("Invalid Rutgers open-seat response");
    }
    open.add(index);
  }
  return open;
}

// Recognize only compact arrays of 1–6 decimal digits. Any other syntax
// uses the original JSON decoder and validation, including escaped digits.
function compactIndexes(text: string): Set<string> | undefined {
  const end = text.length - 1;
  if (text[0] !== "[" || text[end] !== "]") return;
  const open = new Set<string>();
  let i = 1;
  while (i < end) {
    const quoted = text[i] === '"';
    if (quoted) i++;
    const start = i;
    while (i < end) {
      const digit = text.charCodeAt(i) - 48;
      if (digit < 0 || digit > 9) break;
      if (++i - start > 6) return;
    }
    if (start === i || (!quoted && text[start] === "0" && i - start > 1)) return;
    open.add(text.slice(start, i));
    if (quoted && text[i++] !== '"') return;
    if (i === end) break;
    if (text[i++] !== "," || i >= end) return;
  }
  return open;
}

// Only share successfully validated snapshots. Every poll still fetches
// Rutgers and dispatches all watches, including new watches and retries.
export class OpenFeedDecoder {
  private last = new Map<string, { text: string; open: ReadonlySet<string> }>();

  decode(url: string, text: string): ReadonlySet<string> {
    const previous = this.last.get(url);
    if (previous?.text === text) return previous.open;
    const open = compactIndexes(text) ?? validatedIndexes(JSON.parse(text));
    if (text.length <= 1_000_000) {
      if (!previous && this.last.size >= 4) this.last.delete(this.last.keys().next().value!);
      this.last.set(url, { text, open });
    }
    return open;
  }
}
