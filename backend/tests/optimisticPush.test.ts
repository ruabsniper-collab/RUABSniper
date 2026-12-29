import test from "node:test";
import assert from "node:assert/strict";
import { createOptimisticPush, PRIMARY_LEASE_MARGIN_MS, SUBSCRIPTION_CACHE_TTL_MS } from "../lib/optimisticPush.js";

const sub = {
  device_id: "dev-1",
  endpoint: "https://web.push.apple.com/abc",
  p256dh: "p256dh",
  auth: "auth",
  app_origin: "https://ruabsniper.xyz",
};

test("optimisticPush enforces primary standby lease margin", () => {
  let clock = 1_000;
  const state = createOptimisticPush(() => clock);

  assert.equal(state.isPrimaryReady(), false, "Closed before first successful heartbeat");
  state.setHeartbeatOk();
  assert.equal(state.isPrimaryReady(), true);

  clock += PRIMARY_LEASE_MARGIN_MS;
  assert.equal(state.isPrimaryReady(), true, "Still ready at exact margin boundary");

  clock += 1;
  assert.equal(state.isPrimaryReady(), false, "Falls back to claim-first once lease nears expiry");

  state.setHeartbeatOk();
  assert.equal(state.isPrimaryReady(), true);
  state.clearHeartbeat();
  assert.equal(state.isPrimaryReady(), false, "Heartbeat failure immediately disables parallel push");
});

test("optimisticPush expires stale subscriptions and clears deleted ones", () => {
  let clock = 10_000;
  const state = createOptimisticPush(() => clock);

  state.setSubscriptions([sub]);
  assert.deepEqual(state.getSubscription("dev-1"), {
    endpoint: sub.endpoint,
    p256dh: sub.p256dh,
    auth: sub.auth,
    app_origin: sub.app_origin,
  });

  state.updateSubscription("dev-1", null);
  assert.equal(state.getSubscription("dev-1"), null, "Deletion clears cached subscription immediately");

  state.setSubscriptions([sub]);
  clock += SUBSCRIPTION_CACHE_TTL_MS + 1;
  assert.equal(state.getSubscription("dev-1"), null, "Expired cache falls back to fresh DB lookup");
});

test("optimisticPush suppresses local re-sends until confirmed closure", () => {
  let clock = 50_000;
  const state = createOptimisticPush(() => clock);

  assert.equal(state.wasRecentlySent("watch-1"), false);
  state.markSent("watch-1");
  assert.equal(state.wasRecentlySent("watch-1"), true);

  state.forgetSent("watch-1");
  assert.equal(state.wasRecentlySent("watch-1"), false, "Confirmed closure re-arms watch");

  state.markSent("watch-1");
  clock += 10 * 60_000 + 1;
  assert.equal(state.wasRecentlySent("watch-1"), false, "Safety TTL clears guard eventually");
});
