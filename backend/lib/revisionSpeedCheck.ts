import { validRevision } from "./revisionTransport.js";

/** Small alternating, read-only comparison. Warm-up is excluded from the activation gate. */
export async function checkRevisionSpeed(database: () => Promise<string>, api: () => Promise<string>, now = () => performance.now()) {
  validRevision(await database()); validRevision(await api());
  const samples = { database: [] as number[], api: [] as number[] };
  for (let i = 0; i < 5; i++) {
    for (const mode of i % 2 ? ["api", "database"] as const : ["database", "api"] as const) {
      const started = now();
      validRevision(await (mode === "api" ? api() : database()));
      samples[mode].push(now() - started);
    }
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[2];
  const databaseMs = median(samples.database), apiMs = median(samples.api);
  return { databaseMs, apiMs, activate: databaseMs <= apiMs };
}
