/** No waiting queue: excess work stays unclaimed in watches and is reconsidered on the next seat check. */
export class DeliveryPool {
  private jobs = new Map<string, Promise<void>>();
  failures = 0;
  constructor(readonly limit = 32, private onError: (error: unknown) => void = error => console.error("[delivery] failed:", error)) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid delivery limit");
  }
  get active() { return this.jobs.size; }
  has(id: string) { return this.jobs.has(id); }
  tryStart(id: string, work: () => Promise<void>): boolean {
    if (this.jobs.has(id) || this.jobs.size >= this.limit) return false;
    const job = Promise.resolve().then(work).catch(error => {
      this.failures++;
      this.onError(error);
    }).finally(() => { this.jobs.delete(id); });
    this.jobs.set(id, job);
    return true;
  }
  async idle(): Promise<void> { while (this.jobs.size) await Promise.all(this.jobs.values()); }
}
