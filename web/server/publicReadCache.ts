type Cached<T> = { value: T; expires: number };
type Entry<T> = { value?: Cached<T>; pending?: Promise<Cached<T>> };

/** Bounded public metadata only. Concurrent misses share work; errors never become cached responses. */
export class PublicReadCache<T> {
  private entries = new Map<string, Entry<T>>();
  constructor(private capacity: number, private ttlMs: number, private now = Date.now,
    private expiresAt?: (value: T) => number) {}

  read(key: string, load: () => Promise<T>): Promise<Cached<T>> {
    const entry = this.entries.get(key);
    if (entry?.pending) return entry.pending;
    if (entry?.value && entry.value.expires > this.now()) return Promise.resolve(entry.value);
    this.entries.delete(key);
    if (this.entries.size >= this.capacity) {
      const settled = [...this.entries].find(([, candidate]) => !candidate.pending);
      if (!settled) return Promise.reject(new Error("Public metadata refresh capacity reached"));
      this.entries.delete(settled[0]);
    }
    const next: Entry<T> = {};
    next.pending = Promise.resolve().then(load).then(value => {
      next.value = { value, expires: Math.min(this.now() + this.ttlMs, this.expiresAt?.(value) ?? Infinity) };
      return next.value;
    }).catch(error => {
      this.entries.delete(key);
      throw error;
    }).finally(() => { next.pending = undefined; });
    this.entries.set(key, next);
    return next.pending;
  }
}
