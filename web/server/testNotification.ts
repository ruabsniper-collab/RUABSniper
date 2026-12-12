type Subscription = { endpoint: string; p256dh: string; auth: string; app_origin?: string | null };
type Dependencies = {
  lookup(deviceId: string): Promise<Subscription | null>;
  send(subscription: Subscription): Promise<void>;
};

/** Require the browser's subscription secrets; a device ID alone cannot target another user. */
export function createTestNotificationHandler(deps: Dependencies) {
  const attempts = new Map<string, number>();
  return async (body: unknown): Promise<{ status: number; error?: string }> => {
    if (!body || typeof body !== "object") return { status: 400, error: "Invalid request." };
    const { deviceId, endpoint, auth, p256dh } = body as Record<string, unknown>;
    if (typeof deviceId !== "string" || !/^[a-f0-9-]{36}$/i.test(deviceId) ||
        typeof endpoint !== "string" || endpoint.length > 4096 ||
        typeof auth !== "string" || auth.length > 128 ||
        typeof p256dh !== "string" || p256dh.length > 256) {
      return { status: 400, error: "Invalid request." };
    }
    // Subscriptions are client-writable. Never let this endpoint send to an arbitrary server.
    try {
      const url = new URL(endpoint);
      const hosts = ["fcm.googleapis.com", "web.push.apple.com", "updates.push.services.mozilla.com"];
      if (url.protocol !== "https:" || url.port || url.username || url.password ||
          !(hosts.includes(url.hostname) || url.hostname.endsWith(".notify.windows.com"))) {
        return { status: 400, error: "Unsupported push service." };
      }
    } catch { return { status: 400, error: "Invalid push subscription." }; }
    const subscription = await deps.lookup(deviceId);
    if (!subscription || subscription.endpoint !== endpoint || subscription.auth !== auth || subscription.p256dh !== p256dh) {
      return { status: 409, error: "Please turn notifications off and enable them again, then retry." };
    }
    const now = Date.now();
    for (const [key, until] of attempts) if (until <= now) attempts.delete(key);
    // Best-effort server-instance cooldown, plus the client cooldown.
    if (attempts.has(deviceId) || attempts.size >= 1000) return { status: 429, error: "Wait 30 seconds before sending another test." };
    attempts.set(deviceId, now + 30_000);
    try {
      await deps.send(subscription);
      return { status: 200 };
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      return code === 404 || code === 410
        ? { status: 409, error: "This subscription has expired. Turn notifications off and enable them again." }
        : { status: 503, error: "Couldn't send the test. Please try again shortly." };
    }
  };
}
