import type { PushSubscriptionRow } from "../../web/server/subscriptionLookup.js";

// Keep a 20-second safety margin inside poll_primary_ready's 85-second lease
// so the primary worker only pushes in parallel while the backup cron stands down.
export const PRIMARY_LEASE_MARGIN_MS = 65_000;
// Expire cached subscription rows quickly if background refreshes stop arriving.
export const SUBSCRIPTION_CACHE_TTL_MS = 120_000;
// If Apple accepted a push while the DB claim failed, suppress local re-sends
// until the watch is confirmed closed (or this safety bound elapses).
const SENT_GUARD_TTL_MS = 10 * 60_000;

export type OptimisticPushState = {
  isPrimaryReady(): boolean;
  getSubscription(deviceId: string): PushSubscriptionRow | null;
  updateSubscription(deviceId: string, row: PushSubscriptionRow | null): void;
  wasRecentlySent(watchId: string): boolean;
  markSent(watchId: string): void;
  forgetSent(watchId: string): void;
};

export function createOptimisticPush(now: () => number = Date.now) {
  let lastHeartbeatOkAt: number | null = null;
  let subscriptions = new Map<string, { row: PushSubscriptionRow; updatedAt: number }>();
  const sentGuards = new Map<string, number>();

  const setHeartbeatOk = () => {
    lastHeartbeatOkAt = now();
  };

  const clearHeartbeat = () => {
    lastHeartbeatOkAt = null;
  };

  const isPrimaryReady = () => {
    if (lastHeartbeatOkAt === null) return false;
    const age = now() - lastHeartbeatOkAt;
    return age >= 0 && age <= PRIMARY_LEASE_MARGIN_MS;
  };

  const setSubscriptions = (rows: (PushSubscriptionRow & { device_id: string })[]) => {
    const at = now();
    const next = new Map<string, { row: PushSubscriptionRow; updatedAt: number }>();
    for (const row of rows) {
      if (row.endpoint && row.p256dh && row.auth) {
        next.set(row.device_id, {
          row: { endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth, app_origin: row.app_origin ?? null },
          updatedAt: at,
        });
      }
    }
    subscriptions = next;
  };

  const updateSubscription = (deviceId: string, row: PushSubscriptionRow | null) => {
    if (!row || !row.endpoint || !row.p256dh || !row.auth) {
      subscriptions.delete(deviceId);
      return;
    }
    subscriptions.set(deviceId, { row, updatedAt: now() });
  };

  const getSubscription = (deviceId: string): PushSubscriptionRow | null => {
    const entry = subscriptions.get(deviceId);
    if (!entry) return null;
    const age = now() - entry.updatedAt;
    if (age < 0 || age > SUBSCRIPTION_CACHE_TTL_MS) {
      subscriptions.delete(deviceId);
      return null;
    }
    return entry.row;
  };

  const markSent = (watchId: string) => {
    sentGuards.set(watchId, now());
  };

  const wasRecentlySent = (watchId: string): boolean => {
    const at = sentGuards.get(watchId);
    if (at === undefined) return false;
    const age = now() - at;
    if (age < 0 || age > SENT_GUARD_TTL_MS) {
      sentGuards.delete(watchId);
      return false;
    }
    return true;
  };

  const forgetSent = (watchId: string) => {
    sentGuards.delete(watchId);
  };

  return {
    setHeartbeatOk,
    clearHeartbeat,
    isPrimaryReady,
    setSubscriptions,
    updateSubscription,
    getSubscription,
    markSent,
    wasRecentlySent,
    forgetSent,
  };
}
