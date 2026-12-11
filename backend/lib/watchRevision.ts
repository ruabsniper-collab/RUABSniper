/** Check the complete watched state without downloading it. Remember only a revision checked BEFORE the snapshot. */
export class WatchRevision {
  private confirmed: string | undefined;
  private pending: Promise<void> | undefined;
  private epoch = 0;
  checks = 0;
  constructor(private readRevision: () => Promise<string>, private refresh: () => Promise<void>) {}
  invalidate() { this.epoch++; this.confirmed = undefined; }
  async check(): Promise<void> {
    if (!this.pending) this.pending = (async () => {
      const epoch = this.epoch;
      const revision = await this.readRevision();
      this.checks++;
      if (revision !== this.confirmed) {
        await this.refresh();
        // A delayed stream event may be older than the snapshot it overlaps.
        // Never certify the buffered result if an event or reconnect intervened.
        if (this.epoch === epoch) this.confirmed = revision;
      }
    })().finally(() => { this.pending = undefined; });
    await this.pending;
  }
}
