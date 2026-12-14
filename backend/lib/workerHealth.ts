import { termKey, type Term } from "./term.js";

// A separate monitor can still alert when this process or the entire laptop goes offline.
export function heartbeatUrl(value: string | undefined) {
  if (!value || !/^https:\/\/hc-ping\.com\/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)) return null;
  return value;
}

export class WorkerHealth {
  private feeds = new Map<string, number | null>();
  private watches: number | null = null;

  sync(terms: Set<string>, now: number) {
    this.watches = now;
    for (const key of this.feeds.keys()) if (!terms.has(key)) this.feeds.delete(key);
    for (const key of terms) if (!this.feeds.has(key)) this.feeds.set(key, null);
  }
  success(term: Term, now: number) {
    const key = termKey(term);
    if (this.feeds.has(key)) this.feeds.set(key, now);
  }
  ready(now: number) {
    const fresh = (at: number | null) => at !== null && now >= at && now - at < 30_000;
    return fresh(this.watches) && [...this.feeds.values()].every(fresh);
  }
}

export function startMonitor(health: WorkerHealth, url: string) {
  const timer = setInterval(async () => {
    if (!health.ready(Date.now())) {
      console.warn("[health] heartbeat withheld: stale watch sync or semester feed");
      return;
    }
    try {
      const result = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(5000) });
      await result.body?.cancel();
      if (!result.ok) throw new Error();
    } catch { console.warn("[health] monitor unreachable"); }
  }, 60_000);
  return () => clearInterval(timer);
}
