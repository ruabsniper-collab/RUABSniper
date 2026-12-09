/** Keyset pagination avoids both the API row cap and offset shifts when watches are removed. */
export async function readWatchPages<T extends { id: string }>(
  page: (after: string | undefined, limit: number) => Promise<T[]>,
): Promise<T[]> {
  const rows: T[] = [];
  let after: string | undefined;
  for (;;) {
    const batch = await page(after, 500);
    if (!batch.length) return rows;
    const next = batch.at(-1)!.id;
    if (after !== undefined && next <= after) throw new Error("Watch pagination did not advance");
    rows.push(...batch);
    if (batch.length < 500) return rows;
    after = next;
  }
}
