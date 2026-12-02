/** Keep one slow delivery from making every other opening wait in line. */
export async function forEachConcurrent<T>(items: T[], task: (item: T) => Promise<void>, limit = 8): Promise<void> {
  let next = 0;
  const results = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  }));
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
}
