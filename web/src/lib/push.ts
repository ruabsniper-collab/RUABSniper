// Web Push subscribing — the replacement for the mobile app's email-via-
// Resend workaround (see backend/lib/webPush.ts for the sending side). No
// accounts here either: a subscription is just another row keyed by this
// browser's deviceId, same pattern as watches.ts.

import { supabase } from "./supabase";
import { getDeviceId } from "./deviceId";
import { createPushOriginSync } from "./pushOrigin";
import { createPushSetup } from "./pushSetup";

const syncOrigin = createPushOriginSync({
  read: () => localStorage.getItem("ruab.push-origin.v1"),
  remember: endpoint => localStorage.setItem("ruab.push-origin.v1", endpoint),
  async save(subscription) {
    if (!["https://ruab-sniper.vercel.app", "https://ruabsniper.xyz"].includes(location.origin)) return;
    if (!subscription.keys?.p256dh || !subscription.keys.auth) return;
    const { data, error } = await supabase.from("push_subscriptions").update({ app_origin: location.origin })
      .eq("device_id", getDeviceId()).eq("endpoint", subscription.endpoint)
      .eq("p256dh", subscription.keys.p256dh).eq("auth", subscription.keys.auth).select("device_id");
    if (error) throw error;
    if (!data?.length) throw new Error("Subscription changed before origin sync.");
  },
});

export type PushStatus = "unsupported" | "denied" | "unsubscribed" | "subscribed" | "repair";

const setup = createPushSetup(() => localStorage);
export const optedOutOfPush = setup.optedOut;

function statusChanged() {
  window.dispatchEvent(new Event("ruab-push-changed"));
}

export function pushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

// PushManager.subscribe wants the VAPID public key as a raw Uint8Array, but
// it's handed out (by `npx web-push generate-vapid-keys`) as a URL-safe
// base64 string — this is the standard conversion between the two.
function urlBase64ToUint8Array(base64Url: string): Uint8Array {
  const padding = "=".repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export async function getPushStatus(): Promise<PushStatus> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "unsubscribed";
  const registration = await navigator.serviceWorker.getRegistration();
  const existing = await registration?.pushManager.getSubscription();
  if (existing && setup.needsRepair()) return "repair";
  if (existing) void syncOrigin({ ...existing.toJSON(), endpoint: existing.endpoint });
  return existing ? "subscribed" : "unsubscribed";
}

/** Registers the service worker (idempotent) and returns its registration. */
export async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
}

/**
 * Requests notification permission, subscribes to push, and upserts the
 * subscription into Supabase keyed by this device's id. Throws if the user
 * declines the permission prompt or the browser doesn't support push at all
 * — callers should catch and show that as a normal "couldn't enable" state,
 * not a crash.
 */
let subscribing: Promise<void> | null = null;
export function enablePush(): Promise<void> {
  // Search, Settings and the first-watch prompt can overlap as tabs change.
  // Share the original user gesture and save the subscription only once.
  return subscribing ??= subscribe().finally(() => {
    subscribing = null;
    statusChanged();
  });
}

async function subscribe() {
  if (!pushSupported()) throw new Error("This browser doesn't support push notifications.");

  const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
  if (!vapidPublicKey) {
    throw new Error("Notifications are temporarily unavailable. Try again later.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");

  const registration = await ensureServiceWorker();
  const previous = await registration.pushManager.getSubscription();
  // Only rotate an expired endpoint after an explicit reconnect action.
  const needsRotation = previous && setup.shouldRotate();
  if (needsRotation && !await previous.unsubscribe() && await registration.pushManager.getSubscription()) {
    throw new Error("Couldn’t renew this subscription. Try again.");
  }
  setup.set("saving");
  const subscription =
    (previous && !needsRotation ? previous : null) ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      // Cast needed because TS's DOM lib types Uint8Array generically over
      // ArrayBufferLike while PushManager.subscribe's BufferSource wants a
      // plain ArrayBuffer-backed view — the value itself is fine at runtime.
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
    }));

  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.auth || !json.keys.p256dh) throw new Error("Couldn’t register this browser. Try again.");
  const { error } = await supabase.from("push_subscriptions").upsert(
    {
      device_id: getDeviceId(),
      endpoint: json.endpoint,
      p256dh: json.keys?.p256dh,
      auth: json.keys?.auth,
      app_origin: ["https://ruab-sniper.vercel.app", "https://ruabsniper.xyz"].includes(location.origin) ? location.origin : null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "device_id" },
  ).abortSignal(AbortSignal.timeout(20_000));
  if (error) throw new Error("Couldn’t save this device. Check your connection and retry.");
  setup.set(null);
  try { localStorage.setItem("ruab.push-origin.v1", subscription.endpoint); } catch { /* Optional optimization. */ }
}

/** Unsubscribes locally and removes the row so the backend stops trying to send to it. */
export async function disablePush(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) { setup.set("disabled"); return; }
    if (!await subscription.unsubscribe() && await registration?.pushManager.getSubscription()) {
      throw new Error("Couldn’t turn off notifications. Try again.");
    }
    setup.set("disabled");
    const { error } = await supabase.from("push_subscriptions").delete()
      .eq("device_id", getDeviceId()).eq("endpoint", subscription.endpoint)
      .abortSignal(AbortSignal.timeout(20_000));
    if (error) throw new Error("Notifications are off here. Couldn’t remove the old subscription from the server.");
  } finally { statusChanged(); }
}

/** A real server-to-device push, rather than a locally displayed notification. */
export async function sendTestNotification(): Promise<void> {
  if (await getPushStatus() !== "subscribed") throw new Error("Enable notifications before sending a test.");
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = (await registration?.pushManager.getSubscription())?.toJSON();
  if (!subscription?.endpoint || !subscription.keys) throw new Error("Enable notifications again, then retry.");
  const response = await fetch("/api/test-notification", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId: getDeviceId(), endpoint: subscription.endpoint, ...subscription.keys }),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 409) {
    // A previous test can complete after a reconnect in another tab. Never
    // flag the replacement subscription as expired based on an old response.
    const current = (await registration?.pushManager.getSubscription())?.toJSON();
    if (current?.endpoint !== subscription.endpoint || current.keys?.auth !== subscription.keys.auth ||
        current.keys?.p256dh !== subscription.keys.p256dh) {
      throw new Error("Notification settings changed during the test. Check them and try again.");
    }
    setup.set(typeof result?.error === "string" && result.error.includes("expired") ? "expired" : "saving");
    statusChanged();
    throw new Error("This device needs to reconnect before it can receive alerts.");
  }
  if (!response.ok || result?.accepted !== true) throw new Error(result?.error || "Couldn't send the test.");
}

/**
 * Best-effort nudge for people who never noticed the Settings toggle or
 * dismissed the NotificationPrompt banner: called right after a watch is
 * added, it triggers the real permission prompt on the very first watch
 * someone ever adds (the moment "get notified" first becomes concretely
 * relevant), and does nothing on every watch after that. Never throws —
 * this is a courtesy on top of adding the watch, not part of it, so a
 * decline or an unsupported browser must never surface as an error on the
 * primary action.
 */
export async function maybePromptAfterAddingWatch(hadNoWatchesBefore: boolean): Promise<void> {
  if (!hadNoWatchesBefore || optedOutOfPush()) return;
  try {
    if ((await getPushStatus()) === "unsubscribed") await enablePush();
  } catch {
    // Declined, unsupported, or failed silently — same as if this function
    // was never called. The Settings tab and NotificationPrompt banner
    // remain available for anyone who wants to try again later.
  }
}
