// Notification delivery via the standard Web Push API, replacing the old
// Resend-email workaround (see git history for backend/lib/resendEmail.ts) —
// that workaround existed only because real APNs push needs a paid Apple
// Developer Program membership, which a web app never needs at all. Free,
// no account beyond generating a VAPID keypair yourself (`npx web-push
// generate-vapid-keys` — see README), and it sends straight to the specific
// device whose watch fired instead of one fixed address.

import webpush from "web-push";
import { randomBytes } from "node:crypto";
import { supabaseAdmin } from "./supabaseAdmin.js";
import { PushRetryState, type PushDeliveryResult } from "../../web/server/pushRetry.js";
import type { PushSubscriptionLookup, PushSubscriptionRow } from "../../web/server/subscriptionLookup.js";
import { PushTransport } from "../../web/server/pushTransport.js";
import { buildPushMessage } from "../../web/server/pushMessage.js";
import { createWebPushVapidCache } from "./vapidCache.js";
export type { PushSubscriptionLookup } from "../../web/server/subscriptionLookup.js";

const retries = new PushRetryState();
const transport = new PushTransport();
// Non-secret origin-only hints (e.g. "https://web.push.apple.com") so the
// worker can overlap TLS setup with the atomic database claim.
const pushOrigins = new Map<string, string>();
const DEFAULT_PUSH_ORIGIN = "https://web.push.apple.com";
// Measured live against web.push.apple.com: idle TLSv1.3 sockets stay alive past 120s.
// Replenish every 45s whenever less than 70s remains so sockets overlap continuously
// (110s - 45s = 65s <= 70s) and survive a full missed refresh cycle with zero gap.
export const WARM_PRECONNECT_TTL_MS = 110_000;
export const WARM_REFRESH_INTERVAL_MS = 45_000;
export const WARM_MIN_REMAINING_MS = 70_000;
const MAX_WARM_SOCKETS_PER_ORIGIN = 3;
const parseHttpsOrigin = (endpoint?: string | null): string | undefined => {
  if (!endpoint) return undefined;
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === "https:" ? parsed.origin : undefined;
  } catch { return undefined; }
};
export const rememberPushOrigin = (deviceId: string, endpoint?: string | null): void => {
  const origin = parseHttpsOrigin(endpoint);
  if (origin) pushOrigins.set(deviceId, origin);
};
export const forgetPushOrigin = (deviceId: string): void => {
  pushOrigins.delete(deviceId);
};
export const getPushOrigin = (deviceId: string): string | undefined => pushOrigins.get(deviceId);
/** Replace cached origin hints from an authoritative full subscription snapshot. */
export const syncPushOrigins = (rows: { device_id: string; endpoint?: string | null }[]): void => {
  const next = new Map<string, string>();
  for (const row of rows) {
    const origin = parseHttpsOrigin(row.endpoint);
    if (origin) next.set(row.device_id, origin);
  }
  pushOrigins.clear();
  for (const [deviceId, origin] of next) pushOrigins.set(deviceId, origin);
};
export const preconnectPush = (deviceId: string): void => {
  transport.preconnect(pushOrigins.get(deviceId) ?? DEFAULT_PUSH_ORIGIN, 1);
};
export const preconnectPushBatch = (deviceIds: string[]): void => {
  const counts = new Map<string, number>();
  for (const deviceId of deviceIds) {
    const origin = pushOrigins.get(deviceId) ?? DEFAULT_PUSH_ORIGIN;
    counts.set(origin, (counts.get(origin) ?? 0) + 1);
  }
  for (const [origin, count] of counts) {
    transport.preconnect(origin, count);
  }
};
/** Keep up to 3 idle TLS sockets warm per active push host (no HTTP probes or sends). */
export const warmPushConnections = (): void => {
  const counts = new Map<string, number>([[DEFAULT_PUSH_ORIGIN, MAX_WARM_SOCKETS_PER_ORIGIN]]);
  for (const origin of pushOrigins.values()) {
    counts.set(origin, Math.min((counts.get(origin) ?? 0) + 1, MAX_WARM_SOCKETS_PER_ORIGIN));
  }
  for (const [origin, count] of counts) {
    transport.preconnect(origin, count, WARM_PRECONNECT_TTL_MS, WARM_MIN_REMAINING_MS);
  }
  if (vapidCache) vapidCache.warm(counts.keys());
};
export const closePushTransport = () => transport.destroy();
export const canRetryPush = (deviceId: string): boolean => retries.canAttempt(deviceId);

const publicKey = process.env.VAPID_PUBLIC_KEY;
const privateKey = process.env.VAPID_PRIVATE_KEY;
const subject = process.env.VAPID_SUBJECT;

let configured = false;
let vapidCache: ReturnType<typeof createWebPushVapidCache> | undefined;
function ensureConfigured(): boolean {
  if (configured) return true;
  if (!publicKey || !privateKey || !subject) {
    console.warn(
      "[webPush] VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT not set — skipping push send",
    );
    return false;
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
  vapidCache = createWebPushVapidCache(subject, publicKey, privateKey);
  configured = true;
  return true;
}

export type PushPayload = { title: string; body: string; url?: string };

// Exercise the library's lazy signing and encryption setup once, off the alert
// path. No network call, real subscription or reusable encrypted message.
let warmed = false;
export function warmPushPreparation(): boolean {
  if (warmed) return true;
  try {
    if (!ensureConfigured()) return false;
    const origins = new Set([DEFAULT_PUSH_ORIGIN, ...pushOrigins.values()]);
    vapidCache?.warm(origins);
    const receiver = webpush.generateVAPIDKeys();
    webpush.generateRequestDetails({
      endpoint: "https://push.invalid/warmup",
      keys: { p256dh: receiver.publicKey, auth: randomBytes(16).toString("base64url") },
    }, JSON.stringify(buildPushMessage({ title: "Warmup", body: "Warmup", url: "/register?index=00000" },
      "https://ruabsniper.xyz")), { urgency: "high" });
    warmed = true;
    return true;
  } catch {
    // The normal send path can still retry configuration.
    return false;
  }
}

/** One fresh lookup for an opening's recipients; never cached across poll cycles. */
export async function preparePushSubscriptions(deviceIds: string[]): Promise<Map<string, PushSubscriptionLookup>> {
  try {
    const { data, error } = await supabaseAdmin.from("push_subscriptions").select("device_id,endpoint,p256dh,auth,app_origin")
      .in("device_id", deviceIds).abortSignal(AbortSignal.timeout(10_000));
    const rows = new Map((data ?? []).map(row => [row.device_id, row]));
    return new Map(deviceIds.map(id => [id, { data: rows.get(id) ?? null, error }]));
  } catch (error) { return new Map(deviceIds.map(id => [id, { data: null, error }])); }
}

export async function preparePushSubscription(deviceId: string): Promise<PushSubscriptionLookup> {
  try {
    const { data, error } = await supabaseAdmin.from("push_subscriptions").select("endpoint,p256dh,auth,app_origin").eq("device_id", deviceId).abortSignal(AbortSignal.timeout(10_000)).maybeSingle();
    return { data: data as PushSubscriptionLookup["data"], error };
  } catch (error) { return { data: null, error }; }
}

/** Sends one push message to whatever subscription (if any) this device_id has registered. */
export async function sendPushToDevice(deviceId: string, payload: PushPayload, prepared?: PushSubscriptionLookup): Promise<PushDeliveryResult> {
  if (!retries.canAttempt(deviceId)) return "retry";
  let attempted: PushSubscriptionRow | undefined;
  try {
    if (!ensureConfigured()) return retries.failed(deviceId);

    const { data, error } = prepared ?? await preparePushSubscription(deviceId);

    if (error) {
      console.error(`[webPush] failed to look up subscription for ${deviceId}:`, error);
      return retries.failed(deviceId);
    }
    if (!data) {
      console.log(`[webPush] no push subscription for device ${deviceId} — skipping: ${payload.body}`);
      forgetPushOrigin(deviceId);
      retries.reset(deviceId);
      return "skipped";
    }

    attempted = data;
    rememberPushOrigin(deviceId, data.endpoint);
    const subscription = {
      endpoint: data.endpoint as string,
      keys: { p256dh: data.p256dh as string, auth: data.auth as string },
    };

    const endpointOrigin = parseHttpsOrigin(data.endpoint);
    const cachedAuth = endpointOrigin ? vapidCache?.get(endpointOrigin) : undefined;
    const { value: response, connection } = await transport.measure(agent =>
      webpush.sendNotification(
        subscription,
        JSON.stringify(buildPushMessage(payload, data.app_origin ?? undefined)),
        cachedAuth
          ? { urgency: "high", timeout: 10_000, agent, vapidDetails: null as unknown as undefined, headers: { Authorization: cachedAuth } }
          : { urgency: "high", timeout: 10_000, agent },
      ));
    retries.reset(deviceId);
    // Accepted by the push service is not a receipt from the phone.
    console.log(`[webPush] accepted (${response.statusCode}) for device ${deviceId}: ${payload.body}; connection ${JSON.stringify(connection)}`);
    return "sent";
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 404 || statusCode === 410) {
      // Subscription expired or was revoked by the browser — clean it up so
      // future runs stop trying it.
      console.warn(`[webPush] subscription for ${deviceId} is gone (${statusCode}), deleting it`);
      // A phone can renew its subscription while this request is in flight.
      // Remove only the exact expired credentials, never its replacement.
      if (attempted) {
        const { data: removed, error } = await supabaseAdmin.from("push_subscriptions").delete().eq("device_id", deviceId)
          .eq("endpoint", attempted.endpoint).eq("p256dh", attempted.p256dh).eq("auth", attempted.auth)
          .select("device_id").abortSignal(AbortSignal.timeout(10_000));
        if (error || !removed?.length) return retries.failed(deviceId);
        forgetPushOrigin(deviceId);
      }
      retries.reset(deviceId);
      return "skipped";
    } else {
      console.error(`[webPush] send failed for ${deviceId} (${statusCode ?? "network/configuration"}); will retry: ${payload.body}`);
      return retries.failed(deviceId, (err as { headers?: { "retry-after"?: string } }).headers?.["retry-after"]);
    }
  }
}
