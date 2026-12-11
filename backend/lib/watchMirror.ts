type Change<T> = { type: "put"; row: T } | { type: "delete"; id: string };
// The persistent worker also verifies the complete database revision every cycle.
export const WATCH_RECONCILE_MS = 5 * 60_000;

/** Realtime is the fast path; disconnects fail back to an authoritative read on every call. */
export class WatchMirror<T extends { id: string }> {
  private rows = new Map<string, T>();
  private connected = false;
  private dirty = true;
  private epoch = 0;
  private syncedAt = 0;
  private pending: Promise<void> | undefined;
  private buffered: Change<T>[] = [];
  snapshots = 0;
  snapshotBytes = 0;
  changes = 0;

  constructor(private load: () => Promise<T[]>, private now: () => number = Date.now, private reconcileMs = 60_000) {}

  setConnected(connected: boolean) {
    // Even a reconnect that reports SUBSCRIBED twice requires a new snapshot.
    this.connected = connected;
    this.epoch++;
    this.dirty = true;
  }
  invalidate() { this.epoch++; this.dirty = true; }
  put(row: T) { this.apply({ type: "put", row: { ...row } }); }
  remove(id: string) { this.apply({ type: "delete", id }); }
  private apply(change: Change<T>) {
    if (this.pending) this.buffered.push(change);
    if (change.type === "put") this.rows.set(change.row.id, change.row);
    else this.rows.delete(change.id);
    this.changes++;
  }
  async read(): Promise<T[]> {
    if (!this.connected || this.dirty || this.now() - this.syncedAt >= this.reconcileMs) {
      if (!this.pending) {
        const epoch = this.epoch;
        this.buffered = [];
        this.pending = Promise.resolve().then(this.load).then(rows => {
          const next = new Map(rows.map(row => [row.id, { ...row }]));
          for (const change of this.buffered) {
            if (change.type === "put") next.set(change.row.id, change.row);
            else next.delete(change.id);
          }
          this.rows = next;
          this.syncedAt = this.now();
          this.dirty = !this.connected || this.epoch !== epoch;
          this.snapshots++;
          this.snapshotBytes += Buffer.byteLength(JSON.stringify(rows));
        }).catch(error => { this.dirty = true; throw error; }).finally(() => {
          this.pending = undefined;
          this.buffered = [];
        });
      }
      await this.pending;
    }
    return [...this.rows.values()].map(row => ({ ...row }));
  }
  stats() { return { mode: this.connected && !this.dirty ? "realtime" : "fresh-read fallback", rows: this.rows.size,
    snapshots: this.snapshots, snapshotBytes: this.snapshotBytes, changes: this.changes }; }
}
