type Stage = "claim" | "label" | "subscription" | "push";

/** Monotonic server timings. Provider acceptance is not a phone receipt. */
export class AlertTiming {
  private stages: Partial<Record<Stage, number>> = {};
  private queueMs: number;

  constructor(private detectedAt: number, private now: () => number = () => performance.now()) {
    this.queueMs = Math.max(0, Math.round(this.now() - detectedAt));
  }

  async measure<T>(stage: Stage, request: () => PromiseLike<T>): Promise<T> {
    const start = this.now();
    try { return await request(); }
    finally { this.stages[stage] = Math.max(0, Math.round(this.now() - start)); }
  }

  summary(outcome: "accepted" | "retry" | "skipped" | "claim-error") {
    return { outcome, queueMs: this.queueMs, totalMs: Math.max(0, Math.round(this.now() - this.detectedAt)), stagesMs: { ...this.stages } };
  }
}
