import { monitorEventLoopDelay, PerformanceObserver } from "node:perf_hooks";

export type LoopHealthSnapshot = {
  p99Ms: number;
  maxMs: number;
  gcCount: number;
  gcMaxMs: number;
};

/** Lightweight per-heartbeat event-loop lag and GC pause tracker (no network/DB I/O). */
export function createLoopHealth(gcThresholdMs = 10) {
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  let gcCount = 0;
  let gcMaxMs = 0;

  let observer: PerformanceObserver | undefined;
  try {
    observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.duration >= gcThresholdMs) {
          gcCount++;
          if (entry.duration > gcMaxMs) gcMaxMs = entry.duration;
        }
      }
    });
    observer.observe({ entryTypes: ["gc"] });
  } catch {
    observer = undefined;
  }

  const snapshot = (): LoopHealthSnapshot => {
    const snap: LoopHealthSnapshot = {
      p99Ms: Math.max(0, Math.round(histogram.percentile(99) / 1e6)),
      maxMs: Math.max(0, Math.round(histogram.max / 1e6)),
      gcCount,
      gcMaxMs: Math.round(gcMaxMs),
    };
    histogram.reset();
    gcCount = 0;
    gcMaxMs = 0;
    return snap;
  };

  const close = () => {
    observer?.disconnect();
    histogram.disable();
  };

  return { snapshot, close };
}
