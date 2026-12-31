import webpush from "web-push";

// VAPID JWTs default to a 12-hour lifetime; refresh after 6 hours so every
// cached header always has at least 6 hours of validity left.
export const VAPID_CACHE_TTL_MS = 6 * 60 * 60_000;
const MAX_CACHED_ORIGINS = 32;

type BuildHeader = (origin: string) => string;

export function createVapidHeaderCache(
  buildHeader: BuildHeader,
  now: () => number = Date.now,
  ttlMs = VAPID_CACHE_TTL_MS,
) {
  const entries = new Map<string, { authorization: string; expiresAt: number }>();

  const get = (origin: string): string | undefined => {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { return undefined; }
    if (parsed.protocol !== "https:") return undefined;
    const key = parsed.origin;
    const at = now();
    const cached = entries.get(key);
    if (cached && at < cached.expiresAt) return cached.authorization;
    try {
      const authorization = buildHeader(key);
      if (!authorization) return undefined;
      if (!cached && entries.size >= MAX_CACHED_ORIGINS) {
        entries.delete(entries.keys().next().value!);
      }
      entries.set(key, { authorization, expiresAt: at + ttlMs });
      return authorization;
    } catch {
      return undefined;
    }
  };

  const warm = (origins: Iterable<string>) => {
    for (const origin of origins) get(origin);
  };

  return { get, warm };
}

export function createWebPushVapidCache(subject: string, publicKey: string, privateKey: string) {
  return createVapidHeaderCache(origin => {
    const headers = webpush.getVapidHeaders(origin, subject, publicKey, privateKey, "aes128gcm");
    return headers.Authorization;
  });
}
