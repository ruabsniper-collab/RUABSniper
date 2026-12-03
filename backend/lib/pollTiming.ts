export const POLL_INTERVAL_MS = 250;
export const POLL_JITTER_MS = 100;

/** Sequential cycle starts include work time; failures retain the slower retry policy. */
export function pollDelay(cycleMs: number, failures: number, random = Math.random(), requestedDelayMs = 0): number {
  const normal = failures > 0
    ? Math.min(30_000, 2500 * 2 ** failures) + random * 800
    : Math.max(100, POLL_INTERVAL_MS + random * POLL_JITTER_MS - cycleMs);
  return Math.max(normal, Number.isFinite(requestedDelayMs) ? requestedDelayMs : 0);
}

export function retryAfterDelay(value: string | null, now = Date.now()): number {
  if (!value) return 0;
  const normalized = value.trim();
  if (/^[+-]?\d+(?:\.\d+)?$/.test(normalized) && !/^\d+$/.test(normalized)) return 0;
  const delay = /^\d+$/.test(normalized) ? Number(normalized) * 1000 : Date.parse(normalized) - now;
  return Number.isFinite(delay) ? Math.max(0, delay) : 0;
}
