import test from "node:test";
import assert from "node:assert/strict";
import { createTestNotificationHandler } from "../../web/server/testNotification.js";

const subscription = { endpoint: "https://fcm.googleapis.com/fcm/send/test", auth: "secret", p256dh: "key" };
const body = { deviceId: "12345678-1234-1234-1234-123456789012", ...subscription };

test("sends one real push and prevents an immediate repeat", async () => {
  let sent = 0;
  const handler = createTestNotificationHandler({ lookup: async () => subscription, send: async () => { sent++; } });
  assert.equal((await handler(body)).status, 200);
  assert.equal((await handler(body)).status, 429);
  assert.equal(sent, 1);
});

test("a device ID alone or another browser's keys cannot send a push", async () => {
  let sent = 0;
  const handler = createTestNotificationHandler({ lookup: async () => subscription, send: async () => { sent++; } });
  assert.equal((await handler({ deviceId: body.deviceId })).status, 400);
  assert.equal((await handler({ ...body, auth: "wrong" })).status, 409);
  assert.equal(sent, 0);
});

test("rejects arbitrary hosts even when supplied as subscription endpoints", async () => {
  let lookedUp = false;
  const handler = createTestNotificationHandler({ lookup: async () => { lookedUp = true; return subscription; }, send: async () => {} });
  for (const endpoint of ["https://localhost/test", "http://fcm.googleapis.com/test", "https://fcm.googleapis.com.evil.test", "https://fcm.googleapis.com:8443/test"]) {
    assert.equal((await handler({ ...body, endpoint })).status, 400);
  }
  assert.equal(lookedUp, false);
});

test("expired and failed deliveries do not report success", async () => {
  for (const [statusCode, expected] of [[410, 409], [503, 503]]) {
    const handler = createTestNotificationHandler({ lookup: async () => subscription, send: async () => { throw { statusCode }; } });
    assert.equal((await handler(body)).status, expected);
  }
});

test("a missing registration asks the browser to register again", async () => {
  const handler = createTestNotificationHandler({ lookup: async () => null, send: async () => { assert.fail("must not send"); } });
  assert.equal((await handler(body)).status, 409);
});
