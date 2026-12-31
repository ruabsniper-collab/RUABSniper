import { pollDelay } from "./pollTiming.js";
import { termKey, type Term } from "./term.js";

type Entry = { term: Term; due: number; failures: number; healthy: number; recoveryUntil?: number; pending?: Promise<void>; abort?: AbortController };

function transientNetworkFailure(error: unknown) {
  if (!(error instanceof Error) || "retryAfterMs" in error) return false;
  const code = (error.cause as { code?: string } | undefined)?.code;
  return error.name === "TimeoutError" || ["ECONNRESET", "ETIMEDOUT", "EPIPE", "UND_ERR_SOCKET"].includes(code ?? "");
}
type Clock = { now(): number; random(): number; setTimer(work: () => void, ms: number): unknown; clearTimer(timer: unknown): void };
const realClock: Clock = {
  now: () => performance.now(), random: Math.random,
  setTimer: (work, ms) => setTimeout(work, ms), clearTimer: timer => clearTimeout(timer as NodeJS.Timeout),
};

/** Independent semester deadlines; no overlapping requests or unbounded waiting queue. */
export class SemesterPoller<T> {
  private entries = new Map<string, Entry>();
  private jobs = new Set<Promise<void>>();
  private runningTerms = new Set<string>();
  private timer: unknown;
  private stopped = false;
  private pauseUntil = 0;
  completed = 0;
  errors = 0;
  lastMs = 0;
  maxMs = 0;

  constructor(
    private fetch: (term: Term, signal: AbortSignal, timeoutMs: number) => Promise<T>,
    private receive: (term: Term, value: T, elapsedMs: number) => Promise<void>,
    private onError: (term: Term, error: unknown, detail: string) => void,
    private clock: Clock = realClock,
    readonly limit = 4,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid semester request limit");
  }

  get active() { return this.jobs.size; }
  /** Retain the shared watch loop's old outage backoff when every semester is failing. */
  get failureBackoff() {
    return this.entries.size ? Math.min(...[...this.entries.values()].map(entry => entry.failures)) : 0;
  }

  reconcile(terms: Term[]): void {
    if (this.stopped) return;
    const wanted = new Map(terms.map(term => [termKey(term), term]));
    for (const [key, entry] of this.entries) {
      if (!wanted.has(key)) { this.entries.delete(key); entry.abort?.abort(); }
    }
    for (const [key, term] of wanted) {
      if (!this.entries.has(key)) this.entries.set(key, { term: { ...term }, due: this.clock.now(), failures: 0, healthy: 0 });
    }
    this.pump();
  }

  private pump(): void {
    if (this.timer !== undefined) { this.clock.clearTimer(this.timer); this.timer = undefined; }
    if (this.stopped) return;
    const now = this.clock.now();
    const available = [...this.entries.values()].filter(entry => !entry.pending && !this.runningTerms.has(termKey(entry.term))).sort((a, b) => a.due - b.due);
    for (const entry of available) {
      if (this.jobs.size >= this.limit || Math.max(entry.due, this.pauseUntil) > now) break;
      this.start(entry);
    }
    if (this.jobs.size < this.limit) {
      const due = Math.min(...[...this.entries.values()].filter(entry => !entry.pending && !this.runningTerms.has(termKey(entry.term))).map(entry => Math.max(entry.due, this.pauseUntil)));
      if (Number.isFinite(due)) this.timer = this.clock.setTimer(() => { this.timer = undefined; this.pump(); }, Math.max(0, due - this.clock.now()));
    }
  }

  private start(entry: Entry): void {
    const started = this.clock.now();
    entry.abort = new AbortController();
    this.runningTerms.add(termKey(entry.term));
    const current = () => !this.stopped && this.entries.get(termKey(entry.term)) === entry;
    let retryAfterMs = 0;
    // One bounded recovery window after a proven fast feed stalls. A second
    // timeout spends the window even if a few good responses came in between.
    const warm = entry.healthy >= 10;
    const recovering = !warm && started < (entry.recoveryUntil ?? 0);
    const deadline = warm ? 1500 : recovering ? 2500 : 10000;
    let received = false, quickRecovery = false, spentDeadline = false;
    const job = Promise.resolve().then(() => this.fetch(entry.term, entry.abort!.signal, deadline)).then(async value => {
      received = true;
      if (!current()) return;
      const elapsed = this.clock.now() - started;
      this.lastMs = elapsed; this.maxMs = Math.max(this.maxMs, elapsed);
      await this.receive(entry.term, value, elapsed);
      entry.healthy = elapsed < 1000 ? Math.min(10, entry.healthy + 1) : 0;
      if (entry.healthy === 10 || elapsed >= 1000) entry.recoveryUntil = undefined;
      entry.failures = 0; this.completed++;
    }).catch(error => {
      if (!current()) return;
      entry.failures++; this.errors++;
      const requested = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
      retryAfterMs = typeof requested === "number" && Number.isFinite(requested) ? Math.max(0, requested) : 0;
      // A provider Retry-After can cover the IP, so preserve the global pause.
      this.pauseUntil = Math.max(this.pauseUntil, this.clock.now() + retryAfterMs);
      const transient = !received && !retryAfterMs && transientNetworkFailure(error);
      const timedOut = transient && error instanceof Error && error.name === "TimeoutError";
      quickRecovery = (warm && transient) || (recovering && timedOut);
      // A full timeout already cost several poll intervals. Keep the usual
      // 100ms minimum rest plus jitter. Fast resets keep the longer cooldown.
      spentDeadline = timedOut && this.clock.now() - started >= deadline - 1;
      entry.recoveryUntil = warm && timedOut ? this.clock.now() + 5000 : undefined;
      entry.healthy = 0;
      const phase = received ? "dispatch" : "feed";
      const cause = error instanceof Error ? (error.cause as {code?: string} | undefined)?.code ?? error.name : "unknown";
      try { this.onError(entry.term, error, `${phase} ${cause} after ${Math.round(this.clock.now()-started)}ms, ${quickRecovery ? "quick recovery" : "backoff"}`); } catch { /* Logging must not stop scheduling. */ }
    }).finally(() => {
      this.jobs.delete(job); this.runningTerms.delete(termKey(entry.term)); entry.pending = undefined; entry.abort = undefined;
      const delay = quickRecovery ? (spentDeadline ? 100 + this.clock.random() * 50 : 200 + this.clock.random() * 150)
        : pollDelay(this.clock.now() - started, entry.failures, this.clock.random(), retryAfterMs);
      entry.due = this.clock.now() + delay;
      this.pump();
    });
    entry.pending = job; this.jobs.add(job);
  }

  async close(): Promise<void> {
    this.stopped = true;
    if (this.timer !== undefined) this.clock.clearTimer(this.timer);
    for (const entry of this.entries.values()) entry.abort?.abort();
    this.entries.clear();
    await Promise.all(this.jobs);
  }
}
