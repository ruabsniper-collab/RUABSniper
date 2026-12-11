import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, unlink } from "node:fs/promises";

const KEYS = ["WATCH_DATABASE_HOST", "WATCH_DATABASE_USER", "WATCH_DATABASE_PASSWORD_B64"] as const;
export type PrivateDatabaseSettings = Record<typeof KEYS[number], string>;

/** Base64 avoids dotenv/shell quoting pitfalls; it is a secret, not encryption. */
export function updatePrivateDatabaseEnv(current: string, settings: PrivateDatabaseSettings): string {
  for (const key of KEYS) if (!settings[key] || /[\r\n]/.test(settings[key])) throw new Error("Invalid private database settings");
  const lines = current.split(/\r?\n/).filter(line => !KEYS.some(key => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(line)));
  while (lines.at(-1) === "") lines.pop();
  return [...lines, ...KEYS.map(key => `${key}=${settings[key]}`), ""].join("\n");
}

/** Save atomically beside the existing .env, with owner-only Unix permissions. */
export async function savePrivateDatabaseEnv(path: string, settings: PrivateDatabaseSettings) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Expected a regular private environment file");
  const original = await readFile(path, "utf8");
  const next = updatePrivateDatabaseEnv(original, settings);
  const temporary = `${path}.revision-${randomUUID()}.tmp`;
  let temporaryExists = false;
  try {
    const file = await open(temporary, "wx", 0o600);
    temporaryExists = true;
    try { await file.writeFile(next, "utf8"); await file.sync(); }
    finally { await file.close(); }
    // Do not overwrite a concurrent change to credentials or unrelated settings.
    if (await readFile(path, "utf8") !== original) throw new Error("Environment changed during setup; retry setup");
    await rename(temporary, path);
    temporaryExists = false;
  } finally {
    if (temporaryExists) await unlink(temporary).catch(() => {});
  }
}
