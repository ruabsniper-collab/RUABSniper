/** Keep one slow delivery from making every other opening wait in line. */
export async function forEachConcurrent<T>(items: T[], task: (item: T) => Promise<void>, limit = 8): Promise<void> {
  let next = 0;
  let failure: unknown;
  let failed = false;
  const results = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      try { await task(items[next++]); }
      catch (error) { if (!failed) failure = error; failed = true; }
    }
  }));
  if (failed) throw failure;
  const unexpected = results.find(result => result.status === "rejected");
  if (unexpected?.status === "rejected") throw unexpected.reason;
}
