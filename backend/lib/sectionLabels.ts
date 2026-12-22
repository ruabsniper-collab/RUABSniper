export type SectionLabelKey = { year: number; code: number; index: string };
export type SectionLabelEntry = SectionLabelKey & { label: string };
export const labelKey = (key: SectionLabelKey) => `${key.year}:${key.code}:${key.index}`;

/** Public course names only. Watches, subscriptions and seats are never cached. */
export class SectionLabelCache {
  private entries = new Map<string, { label: string; expires: number }>();
  private active = new Map<string, SectionLabelKey>();
  private lastKeys?: readonly SectionLabelKey[];
  private pending: Promise<void> | undefined;
  private retryAfter = 0;

  constructor(private load: (keys: SectionLabelKey[]) => Promise<SectionLabelEntry[]>, private now: () => number = Date.now) {}

  get(key: SectionLabelKey): string | undefined {
    const entry = this.entries.get(labelKey(key));
    return entry && entry.expires > this.now() ? entry.label : undefined;
  }

  // Callers can reuse the same immutable key list across multiple feeds.
  warm(keys: readonly SectionLabelKey[]): void {
    if (keys !== this.lastKeys) {
      this.lastKeys = keys;
      this.active = new Map(keys.filter(key => /^\d{1,6}$/.test(key.index)).map(key => [labelKey(key), key]));
      for (const key of this.entries.keys()) if (!this.active.has(key)) this.entries.delete(key);
    }
    if (this.pending || this.now() < this.retryAfter) return;
    const wanted = this.active;
    const missing = [...wanted.values()].filter(key => this.get(key) === undefined);
    if (!missing.length) return;
    this.retryAfter = this.now() + 5_000;
    this.pending = Promise.resolve().then(() => this.load(missing)).then(rows => {
      const expires = this.now() + 5 * 60_000;
      for (const row of rows) {
        const key = labelKey(row);
        if (wanted.has(key) && this.active.has(key) && typeof row.label === "string" && row.label.length > 0) {
          this.entries.set(key, { label: row.label, expires });
        }
      }
    }).catch(() => {
      // The ordinary on-demand lookup remains available after a failed warm.
    }).finally(() => { this.pending = undefined; });
  }

  async idle(): Promise<void> { await this.pending; }
}
