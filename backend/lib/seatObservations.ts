import { termKey, type Term } from "./term.js";

export type Opening = {
  term_year: number; term_code: number; index_number: string;
  opened_ms: number; duration_ms: number | null;
};
export type Coverage = { term_year: number; term_code: number; start_ms: number; end_ms: number };
type Feed = {
  since: number;
  at: number; previous: ReadonlySet<string>;
  closing: Map<string, number>; starts: Map<string, number>;
};

export class SeatObservations {
  private feeds = new Map<string, Feed>();
  private pending = new Map<string, Opening>();
  private coverage = new Map<string, Coverage>();
  private sending?: Promise<void>;

  constructor(private write: (batch: Opening[]) => Promise<void>,
    private checkpoint?: (batch: Coverage[]) => Promise<void>) {}

  retain(terms: Set<string>) {
    for (const key of this.feeds.keys()) if (!terms.has(key)) this.feeds.delete(key);
  }

  observe(term: Term, open: ReadonlySet<string>, now: number) {
    const key = termKey(term);
    const feed = this.feeds.get(key);
    const reset = () => this.feeds.set(key, { since: now, at: now, previous: open, closing: new Map(), starts: new Map() });
    // Startup, long gaps and bulk catalog changes are baselines, never a burst of openings.
    if (!feed || now - feed.at > 5_000 || now <= feed.at) { reset(); return; }
    const added: string[] = [], removed: string[] = [];
    const limit = Math.max(25, feed.previous.size * .05);
    for (const id of open) {
      if (!feed.previous.has(id)) added.push(id);
      if (added.length > limit) { reset(); return; }
    }
    for (const id of feed.previous) {
      if (!open.has(id)) removed.push(id);
      if (removed.length > limit) { reset(); return; }
    }
    feed.at = now;
    feed.previous = open;
    // Never certify a period if we can't queue its events.
    if (this.pending.size + added.length + feed.closing.size + removed.length > 5000) {
      reset(); return;
    }
    const record = (index: string, start: number, duration: number | null) => {
      const id = key + ":" + index + ":" + start;
      this.pending.set(id, {term_year:term.year, term_code:term.code, index_number:index,
        opened_ms:start, duration_ms:duration});
    };
    for (const index of removed) feed.closing.set(index, now);
    // Confirm old closures first. The next poll may be a reopening exactly at the cutoff.
    for (const [index, since] of feed.closing) {
      if (now - since < 6_000) continue;
      feed.closing.delete(index);
      const start = feed.starts.get(index);
      if (start !== undefined) {
        // Count to the first missing snapshot, excluding close-confirmation time.
        record(index, start, since - start);
        feed.starts.delete(index);
      }
    }
    for (const index of added) {
      if (feed.closing.delete(index)) continue;
      feed.starts.set(index, now);
      record(index, now, null);
    }
    if (this.checkpoint) {
      const id = key + ":" + feed.since;
      if (!this.coverage.has(id) && this.coverage.size >= 500) this.coverage.delete(this.coverage.keys().next().value!);
      this.coverage.set(id, {term_year:term.year,term_code:term.code,start_ms:feed.since,end_ms:now});
    }
  }

  // Called only after polling stops. Finish any in-flight upload before
  // draining the remaining bounded queue and certifying the final span.
  async drain() {
    await this.sending;
    while (this.pending.size > 500) await this.flush();
    await this.flush(true);
  }

  async flush(includeCoverage = false) {
    if (this.sending) return this.sending;
    // Snapshot evidence before uploading, and only advance it after all
    // corresponding openings have been acknowledged.
    const spans = includeCoverage && this.pending.size <= 500 ? [...this.coverage] : [];
    if (!this.pending.size && !spans.length) return;
    const entries = [...this.pending].slice(0,500);
    this.sending = (async () => {
      if (entries.length) await this.write(entries.map(([,row]) => row));
      // A close may have replaced its opening while the batch was in flight.
      for (const [id,row] of entries) if (this.pending.get(id) === row) this.pending.delete(id);
      if (spans.length) {
        await this.checkpoint!(spans.map(([,span]) => span));
        for (const [id,span] of spans) if (this.coverage.get(id) === span) this.coverage.delete(id);
      }
    })().finally(() => { this.sending = undefined; });
    return this.sending;
  }
}
