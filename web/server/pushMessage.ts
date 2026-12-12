export type PushMessage = { title: string; body: string; url?: string };
type DirectNotification = {
  title: string; body: string; navigate: string; icon: string; badge: string;
  tag: string; data: { url: string };
};
export type PushWireMessage = PushMessage & { url: string; web_push?: 8030; mutable?: false; notification?: DirectNotification };

function navigationPath(value?: string): string {
  // Resolve against the subscription's own origin on the receiving device, not
  // a hardcoded host. Existing Vercel installs and custom-domain installs differ.
  if (!value?.startsWith("/") || value.startsWith("//")) return "/watches";
  try {
    const base = "https://push-origin.invalid";
    const parsed = new URL(value, base);
    if (parsed.origin !== base) return "/watches";
    if (parsed.pathname === "/register" && !/^\d{1,6}$/.test(parsed.searchParams.get("index") ?? "")) return "/watches";
    return parsed.pathname + parsed.search + parsed.hash;
  } catch { return "/watches"; }
}

/** One encrypted message: native display on supporting browsers, existing SW on older ones. */
export function buildPushMessage(payload: PushMessage, subscriptionOrigin?: string): PushWireMessage {
  const path = navigationPath(payload.url);
  const legacy = { title: payload.title, body: payload.body, url: path };
  // Shipping WebKit parses URLs without a base. Only opt in when the sender
  // knows this subscription's origin; guessing would break custom-domain installs.
  if (!subscriptionOrigin || !["https://ruab-sniper.vercel.app", "https://ruabsniper.xyz"].includes(subscriptionOrigin)) return legacy;
  const navigate = new URL(path, subscriptionOrigin).href;
  const icon = new URL("/icon.png", subscriptionOrigin).href;
  const message: PushWireMessage = { ...legacy, web_push: 8030, mutable: false,
    notification: { title: payload.title, body: payload.body, navigate,
      icon, badge: icon, tag: `ruab:${path}`, data: { url: path } } };
  // Preserve the existing send path for unusually large labels instead of
  // letting compatibility fields push a previously valid message over the limit.
  return Buffer.byteLength(JSON.stringify(message), "utf8") <= 3_800 ? message : legacy;
}
