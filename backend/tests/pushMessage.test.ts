import assert from "node:assert/strict";
import test from "node:test";
import { buildPushMessage } from "../../web/server/pushMessage.js";

const url = "/register?index=18415&year=2027&code=1&label=Organic%20Chemistry";
test("one payload supports native display without a worker and preserves older installed workers", () => {
  const payload = buildPushMessage({ title: "A seat opened up!", body: "Organic Chemistry section 04", url });
  assert.equal(payload.web_push, 8030);
  assert.equal(payload.mutable, false, "No service worker is required before displaying the alert");
  assert.deepEqual(payload.notification, { title: payload.title, body: payload.body, navigate: url,
    icon: "/icon.png", badge: "/icon.png", tag: `ruab:${url}`, data: { url } });
  // Deployed older workers consume these exact top-level fields.
  const { title, body, url: legacyUrl } = JSON.parse(JSON.stringify(payload));
  assert.equal(title, payload.notification!.title); assert.equal(body, payload.notification!.body);
  assert.equal(legacyUrl, payload.notification!.navigate);
});

test("navigation stays on the installed origin for both Vercel and custom-domain users", () => {
  const message = buildPushMessage({ title: "Seat alert", body: "Index 18415", url });
  for (const origin of ["https://ruab-sniper.vercel.app", "https://ruabsniper.xyz"]) {
    const native = new URL(message.notification!.navigate, origin);
    const legacy = new URL(message.url, origin);
    assert.equal(native.href, legacy.href); assert.equal(native.origin, origin);
    assert.equal(native.searchParams.get("index"), "18415"); assert.equal(native.searchParams.get("year"), "2027");
    assert.equal(native.searchParams.get("code"), "1");
  }
});

test("missing, invalid and external links cannot redirect a notification to another origin", () => {
  for (const invalid of [undefined, "https://evil.example/register?index=12345", "//evil.example", "/\\evil.example", "javascript:alert(1)", "/register?index=oops"]) {
    const message = buildPushMessage({ title: "Seat alert", body: "Test", url: invalid });
    assert.equal(message.url, "/watches"); assert.equal(message.notification!.navigate, "/watches");
  }
  assert.equal(buildPushMessage({ title: "Settings test", body: "Test", url: "/settings" }).notification!.navigate, "/settings");
});

test("oversized compatibility envelopes preserve the original message instead of introducing a send failure", () => {
  const input = { title: "Seat alert", body: "科".repeat(650), url };
  const message = buildPushMessage(input);
  assert.equal(message.web_push, undefined); assert.deepEqual(message, input);
  assert.ok(Buffer.byteLength(JSON.stringify(message), "utf8") < 3_800);
  const normal = buildPushMessage({ title: "Seat alert", body: "Electroanalytical Chemistry", url });
  assert.equal(normal.web_push, 8030); assert.ok(Buffer.byteLength(JSON.stringify(normal), "utf8") < 3_800);
});
