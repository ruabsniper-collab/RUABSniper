/** Check the complete watched state without downloading it. Remember only a revision checked BEFORE the snapshot. */
export class WatchRevision {
  private confirmed: string | undefined;
  private pending: Promise<void> | undefined;
  checks = 0;
  constructor(private readRevision: () => Promise<string>, private refresh: () => Promise<void>) {}
  async check(): Promise<void> {
    if (!this.pending) this.pending = (async () => {
      const revision = await this.readRevision();
      this.checks++;
      if (revision !== this.confirmed) {
        await this.refresh();
        this.confirmed = revision;
      }
    })().finally(() => { this.pending = undefined; });
    await this.pending;
  }
}
