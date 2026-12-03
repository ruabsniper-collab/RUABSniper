export const POLL_INTERVAL_MS = 1000;
export const POLL_JITTER_MS = 100;

/** Sequential cycle starts include work time; failures retain the slower retry policy. */
export function pollDelay(cycleMs: number, failures: number, random = Math.random()): number {
  return failures > 0
    ? Math.min(30_000, 2500 * 2 ** failures) + random * 800
    : Math.max(100, POLL_INTERVAL_MS + random * POLL_JITTER_MS - cycleMs);
}
