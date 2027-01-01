import type { SectionWithCourse } from "../types/db";
import type { Term } from "./term";

export type AvailabilityFilter = "all" | "open" | "closed";

export function filterByAvailability(sections: SectionWithCourse[], status: AvailabilityFilter = "all"): SectionWithCourse[] {
  if (status === "all") return sections;
  // Unknown status is neither open nor closed. Don't turn a Rutgers outage
  // into an empty result that looks like every section is full.
  if (sections.some(section => section.open === null)) throw new Error("Could not verify seats with Rutgers. Try again to filter by availability.");
  return sections.filter(section => section.open === (status === "open"));
}

async function readSeats(term: Term, signal: AbortSignal) {
  const response = await fetch(`/api/availability?year=${term.year}&term=${term.code}`, {
    signal,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Could not verify seats with Rutgers");
  const data = await response.json();
  if (!Array.isArray(data.openIndexes) || !data.openIndexes.every((index: unknown) => typeof index === "string") ||
      typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt))) {
    throw new Error("Invalid seat availability response");
  }
  return { openIndexes: new Set<string>(data.openIndexes), checkedAt: data.checkedAt as string };
}

type SeatRequest = {
  started: number;
  response: ReturnType<typeof readSeats>;
  controller: AbortController;
  readers: number;
};
const pending = new Map<string, SeatRequest>();
const recent = new Map<string, Awaited<ReturnType<typeof readSeats>>>();
const MAX_FILTER_SEAT_AGE_MS = 5_000;

// Only search criteria changes opt in. Preserve the original verification time.
export function recentFilterSeats(term: Term) {
  const data = recent.get(term.year + ":" + term.code);
  if (!data) return null;
  const age = Date.now() - Date.parse(data.checkedAt);
  return age >= 0 && age <= MAX_FILTER_SEAT_AGE_MS ? data : null;
}

// Search and Snipes often refresh on the same focus event. Only join an
// overlapping read, never serve a completed response to the next refresh.
export async function getAvailability(term: Term, signal?: AbortSignal, options?: { joinPending?: boolean }) {
  signal?.throwIfAborted();
  const key = term.year + ":" + term.code;
  let current = pending.get(key);
  if (!current || current.controller.signal.aborted || (!options?.joinPending && performance.now() - current.started > 150)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const response = readSeats(term, controller.signal).then(data => {
      const prior = recent.get(key);
      if (!prior || Date.parse(data.checkedAt) >= Date.parse(prior.checkedAt)) {
        recent.delete(key);
        recent.set(key, data);
        if (recent.size > 4) recent.delete(recent.keys().next().value!);
      }
      return data;
    }).finally(() => {
      clearTimeout(timer);
      if (pending.get(key)?.controller === controller) pending.delete(key);
    });
    current = { started: performance.now(), response, controller, readers: 0 };
    pending.set(key, current);
  }
  const entry = current;
  entry.readers++;
  if (!signal) return entry.response;
  return new Promise<Awaited<typeof entry.response>>((resolve, reject) => {
    const cancel = () => {
      if (--entry.readers === 0) entry.controller.abort();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    entry.response.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

export function getSearchAvailability(term: Term, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const checked = recentFilterSeats(term);
  return checked ? Promise.resolve(checked) : getAvailability(term, signal, { joinPending: true });
}

export function applyAvailability(sections: SectionWithCourse[], live: Awaited<ReturnType<typeof getAvailability>> | null): SectionWithCourse[] {
  return sections.map(section => ({ ...section, open: live ? live.openIndexes.has(section.index_number) : null, availabilityCheckedAt: live?.checkedAt ?? null }));
}

export async function verifyAvailability(sections: SectionWithCourse[], signal?: AbortSignal): Promise<SectionWithCourse[]> {
  const terms = new Map<string, Term>();
  for (const section of sections) {
    terms.set(`${section.term_year}:${section.term_code}`, { year: section.term_year, code: section.term_code });
  }
  const availability = new Map<string, Awaited<ReturnType<typeof getAvailability>> | null>();
  await Promise.all([...terms].map(async ([key, term]) => {
    try {
      availability.set(key, await getAvailability(term, signal));
    } catch (error) {
      if (signal?.aborted) throw error;
      availability.set(key, null);
    }
  }));
  return sections.map((section) => {
    const live = availability.get(`${section.term_year}:${section.term_code}`);
    return { ...section, open: live ? live.openIndexes.has(section.index_number) : null, availabilityCheckedAt: live?.checkedAt ?? null };
  });
}
