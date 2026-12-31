import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import webpush from "web-push";
import { createVapidHeaderCache, createWebPushVapidCache, VAPID_CACHE_TTL_MS } from "../lib/vapidCache.js";
import { createLoopHealth } from "../lib/loopHealth.js";

test("VAPID header cache reuses signed tokens per origin and refreshes before expiry", () => {
  let now = 1_000;
  let signed = 0;
  const cache = createVapidHeaderCache(origin => `vapid t=${origin}-${++signed}, k=test`, () => now);

  const a1 = cache.get("https://web.push.apple.com");
  const a2 = cache.get("https://web.push.apple.com/path/secret");
  assert.equal(a1, a2, "Same origin reuses cached Authorization header");
  assert.equal(signed, 1);

  const f1 = cache.get("https://fcm.googleapis.com");
  assert.notEqual(f1, a1, "Different push origins keep separate JWTs");
  assert.equal(signed, 2);

  assert.equal(cache.get("http://insecure.example.test"), undefined);
  assert.equal(cache.get("not-a-url"), undefined);
  assert.equal(signed, 2);

  now += VAPID_CACHE_TTL_MS + 1;
  const a3 = cache.get("https://web.push.apple.com");
  assert.notEqual(a3, a1, "Expired entry refreshes cleanly");
  assert.equal(signed, 3);
});

test("cached Authorization header works cleanly with web-push generateRequestDetails", () => {
  const vapid = webpush.generateVAPIDKeys();
  const receiver = webpush.generateVAPIDKeys();
  const cache = createWebPushVapidCache("mailto:test@example.test", vapid.publicKey, vapid.privateKey);
  const auth = cache.get("https://web.push.apple.com");
  assert.ok(auth && auth.startsWith("vapid t=") && auth.endsWith(`, k=${vapid.publicKey}`));

  const details = webpush.generateRequestDetails(
    {
      endpoint: "https://web.push.apple.com/test",
      keys: { p256dh: receiver.publicKey, auth: randomBytes(16).toString("base64url") },
    },
    JSON.stringify({ title: "Test", body: "Body", url: "/register?index=12345" }),
    { urgency: "high", vapidDetails: null as unknown as undefined, headers: { Authorization: auth } },
  );
  assert.equal(details.headers.Authorization, auth);
  assert.equal(details.headers["Content-Encoding"], "aes128gcm");
  assert.ok(Buffer.isBuffer(details.body) && details.body.length > 0);
});

test("loop health reports numeric lag metrics and resets between heartbeats", async () => {
  const loop = createLoopHealth(10);
  try {
    await new Promise(resolve => setTimeout(resolve, 25));
    const snap = loop.snapshot();
    assert.ok(Number.isFinite(snap.p99Ms) && snap.p99Ms >= 0);
    assert.ok(Number.isFinite(snap.maxMs) && snap.maxMs >= 0);
    assert.ok(Number.isInteger(snap.gcCount) && snap.gcCount >= 0);
  } finally {
    loop.close();
  }
});
