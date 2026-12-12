export type PushSubscriptionRow = { endpoint: string; p256dh: string; auth: string; app_origin?: string | null };
export type PushSubscriptionLookup = { data: PushSubscriptionRow | null; error: unknown };

/** Fresh, bounded batches for one detection cycle; never retained between cycles. */
export function createSubscriptionLookup(load: (ids: string[]) => Promise<Map<string, PushSubscriptionLookup>>) {
  const requests = new Map<string, Promise<PushSubscriptionLookup>>();
  let waiting = new Map<string, (value: PushSubscriptionLookup) => void>();
  function flush() {
    const batch = waiting;
    waiting = new Map();
    const ids = [...batch.keys()];
    for (let offset = 0; offset < ids.length; offset += 100) {
      const group = ids.slice(offset, offset + 100);
      // Resolve failures as delivery results so an already-owned claim can be released for retry.
      void Promise.resolve().then(() => load(group)).then(rows => {
        for (const id of group) batch.get(id)!(rows.get(id) ?? { data: null, error: null });
      }).catch(error => {
        for (const id of group) batch.get(id)!({ data: null, error });
      });
    }
  }
  return (id: string): Promise<PushSubscriptionLookup> => {
    let request = requests.get(id);
    if (!request) {
      request = new Promise(resolve => {
        if (waiting.size === 0) queueMicrotask(flush);
        waiting.set(id, resolve);
      });
      requests.set(id, request);
    }
    return request;
  };
}
