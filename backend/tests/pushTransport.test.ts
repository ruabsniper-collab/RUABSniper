import assert from "node:assert/strict";
import test from "node:test";
import { Agent, createServer, globalAgent, request, type Server } from "node:https";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import webpush from "web-push";
import { PushTransport } from "../../web/server/pushTransport.js";
import { buildPushMessage } from "../../web/server/pushMessage.js";

const ca = readFileSync(new URL("./fixtures/push-tls/cert.pem", import.meta.url), "utf8");
const key = readFileSync(new URL("./fixtures/push-tls/key.pem", import.meta.url), "utf8");
const credentials = webpush.generateVAPIDKeys();
const received: Buffer[] = [];
function send(endpoint: string, agent: Agent, timeout = 10_000) {
  const receiver = webpush.generateVAPIDKeys();
  return webpush.sendNotification({ endpoint, keys: { p256dh: receiver.publicKey, auth: randomBytes(16).toString("base64url") } },
    JSON.stringify(buildPushMessage({ title: "Local transport test", body: "Not a real seat alert", url: "/register?index=13913&year=2027&code=1" }, "https://ruab-sniper.vercel.app")), { agent, urgency: "high", timeout,
      vapidDetails: { subject: "mailto:test@example.test", publicKey: credentials.publicKey, privateKey: credentials.privateKey } });
}
async function listen(mode: "accept" | "stall" | "reset" = "accept") {
  let connections = 0;
  const server = createServer({ key, cert: ca }, (req, res) => {
    const chunks: Buffer[] = [];
    assert.equal(req.headers.urgency, "high");
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      received.push(Buffer.concat(chunks));
      if (mode === "stall") return;
      if (mode === "reset") { req.socket.destroy(); return; }
      res.writeHead(201); res.end();
    });
  });
  server.keepAliveTimeout = 60_000;
  server.on("secureConnection", () => { connections++; });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, endpoint: `https://127.0.0.1:${(server.address() as AddressInfo).port}/push`, connections: () => connections };
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test("real encrypted SDK sends reuse TLS after the default pool expires without additional requests", async () => {
  const local = await listen(); const pool = new PushTransport(ca);
  const baseline = new Agent({ ...globalAgent.options, keepAlive: true, timeout: 5_000, ca, rejectUnauthorized: true });
  const countBefore = received.length;
  try {
    const cold = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(cold.value.statusCode, 201); assert.equal(cold.connection.reused, false);
    assert.equal(typeof cold.connection.setupMs, "number");
    assert.equal(typeof cold.connection.tcpMs, "number");
    assert.equal(typeof cold.connection.tlsMs, "number");
    await send(local.endpoint, baseline);
    assert.equal(local.connections(), 2);
    await new Promise(resolve => setTimeout(resolve, 5_300));
    await send(local.endpoint, baseline);
    const warm = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(warm.connection.reused, true); assert.equal(warm.connection.setupMs, undefined);
    assert.equal(warm.connection.dnsMs, undefined); assert.equal(warm.connection.tcpMs, undefined); assert.equal(warm.connection.tlsMs, undefined);
    assert.equal(local.connections(), 3, "Default path reconnects; push-only pool avoids that TCP/TLS setup");
    assert.deepEqual(pool.stats(), { created: 1, reused: 1 });
    assert.equal(received.length - countBefore, 4, "Pooling sends no probes or extra notifications");
    console.log("[push-connection-comparison] four localhost sends: default two connections; push pool one connection; no extra HTTP requests; not phone-delivery timings");
  } finally { pool.destroy(); baseline.destroy(); await close(local.server); }
});

test("a full 32-recipient burst stays parallel and its next burst reuses all connections", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    const first = await Promise.all(Array.from({ length: 32 }, () => pool.measure(agent => send(local.endpoint, agent))));
    assert.ok(first.every(result => result.value.statusCode === 201 && !result.connection.reused && typeof result.connection.setupMs === "number"));
    const second = await Promise.all(Array.from({ length: 32 }, () => pool.measure(agent => send(local.endpoint, agent))));
    assert.ok(second.every(result => result.value.statusCode === 201 && result.connection.reused && result.connection.setupMs === undefined));
    assert.deepEqual(pool.stats(), { created: 32, reused: 32 });
    assert.equal(local.connections(), 32); assert.equal(received.length - before, 64);
    assert.equal(new Set(received.slice(before).map(body => body.toString("base64"))).size, 64, "Each notification is freshly encrypted");
    assert.equal(Object.values(pool.requests).flat().length, 0, "No transport queue added");
  } finally { pool.destroy(); await close(local.server); }
});

test("closed idle provider sockets reconnect normally without extra sends", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    await pool.measure(agent => send(local.endpoint, agent));
    local.server.closeIdleConnections();
    // Wait for the client to observe the FIN; no retries or probes are introduced.
    await new Promise(resolve => setTimeout(resolve, 40));
    const next = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(next.value.statusCode, 201); assert.equal(next.connection.reused, false);
    assert.equal(local.connections(), 2); assert.equal(received.length - before, 2);
  } finally { pool.destroy(); await close(local.server); }
});

test("system trust and hostname validation remain enforced", async () => {
  const local = await listen(), untrusted = new PushTransport(), trusted = new PushTransport(ca);
  try {
    await assert.rejects(untrusted.measure(agent => send(local.endpoint, agent)), /self-signed certificate/);
    await assert.rejects(new Promise((resolve, reject) => {
      const req = request(local.endpoint, { agent: trusted, servername: "wrong.example", timeout: 1000 }, resolve);
      req.on("error", reject); req.end();
    }), /Hostname\/IP does not match certificate/);
    assert.equal(untrusted.options.rejectUnauthorized, true);
    assert.equal(trusted.options.rejectUnauthorized, true);
  } finally { untrusted.destroy(); trusted.destroy(); await close(local.server); }
});

test("the SDK timeout still wins over the longer idle retention and failures are not retried secretly", async () => {
  for (const mode of ["stall", "reset"] as const) {
    const local = await listen(mode), pool = new PushTransport(ca); const before = received.length;
    try {
      await assert.rejects(pool.measure(agent => send(local.endpoint, agent, 100)), mode === "stall" ? /Socket timeout/ : /socket hang up/);
      assert.equal(received.length - before, 1, "Only the existing delivery layer may decide when to retry");
      assert.equal(local.connections(), 1);
    } finally { pool.destroy(); await close(local.server); }
  }
});

test("preconnect overlaps TLS setup with the claim and reuses one connection with zero extra requests", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    assert.equal(pool.preconnect(local.endpoint), true);
    assert.equal(pool.preconnect(local.endpoint), false, "Deduplicates in-flight preconnect for the same host");
    await new Promise(resolve => setTimeout(resolve, 60));
    const warm = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(warm.value.statusCode, 201);
    assert.equal(warm.connection.preconnected, true);
    assert.equal(warm.connection.reused, true);
    assert.equal(warm.connection.setupMs, undefined);
    assert.equal(local.connections(), 1);
    assert.equal(received.length - before, 1, "Preconnect never sends an HTTP request");
    assert.deepEqual(pool.stats(), { created: 1, reused: 1 });
  } finally { pool.destroy(); await close(local.server); }
});

test("an in-flight preconnect is adopted cleanly instead of opening a second TLS socket", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    assert.equal(pool.preconnect(local.endpoint), true);
    const result = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(result.value.statusCode, 201);
    assert.equal(result.connection.preconnected, true);
    assert.equal(local.connections(), 1);
    assert.equal(received.length - before, 1);
  } finally { pool.destroy(); await close(local.server); }
});

test("burst preconnect warms one TLS socket per queued device without over-opening", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    assert.equal(pool.options.timeout, 90_000);
    assert.equal(pool.preconnect(local.endpoint, 3), true);
    assert.equal(pool.preconnect(local.endpoint, 3), false, "Deduplicates once 3 sockets are already warming");
    assert.equal(pool.preconnect(local.endpoint, 1), false, "Single fallback call reuses the burst pool");
    await new Promise(resolve => setTimeout(resolve, 60));
    const results = await Promise.all([1, 2, 3].map(() => pool.measure(agent => send(local.endpoint, agent))));
    assert.ok(results.every(r => r.value.statusCode === 201 && r.connection.preconnected === true && r.connection.reused === true && r.connection.setupMs === undefined));
    assert.equal(local.connections(), 3);
    assert.equal(received.length - before, 3, "Preconnect never sends HTTP requests");
    assert.deepEqual(pool.stats(), { created: 3, reused: 3 });

    // Once all 3 sockets are free in the keep-alive pool, another burst request opens zero new sockets.
    assert.equal(pool.preconnect(local.endpoint, 3), false, "Counts free keep-alive sockets before opening more");
  } finally { pool.destroy(); await close(local.server); }
});

test("half-closed idle preconnected sockets are evicted immediately instead of failing a send", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    assert.equal(pool.preconnect(local.endpoint, 1, 110_000), true);
    await new Promise(resolve => setTimeout(resolve, 60));
    local.server.closeAllConnections();
    await new Promise(resolve => setTimeout(resolve, 50));
    const next = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(next.value.statusCode, 201);
    assert.equal(next.connection.preconnected, undefined, "Dead preconnected socket was evicted");
    assert.equal(next.connection.reused, false);
    assert.equal(received.length - before, 1);
  } finally { pool.destroy(); await close(local.server); }
});

test("warm pool renews expiring TLS sockets proactively with zero cold gap across expiry", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    // Scaled mirror of 110s TTL / 45s refresh / 70s minRemaining:
    // at t=110ms, ~150ms remains (<= 170ms), so replacements open before the old batch dies at t=260ms.
    assert.equal(pool.preconnect(local.endpoint, 3, 260, 170), true);
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(pool.preconnect(local.endpoint, 3, 260, 170), false, "Still above minRemaining threshold");

    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(pool.preconnect(local.endpoint, 3, 260, 170), true, "Proactively opens fresh replacements before expiry");

    // During the replacement handshake or right after rotation, all 3 sends reuse preconnected TLS.
    await new Promise(resolve => setTimeout(resolve, 180)); // past original 260ms expiry!
    const results = await Promise.all([1, 2, 3].map(() => pool.measure(agent => send(local.endpoint, agent))));
    assert.ok(results.every(r => r.value.statusCode === 201 && r.connection.preconnected === true && r.connection.reused === true && r.connection.setupMs === undefined));
    assert.equal(received.length - before, 3, "Renewal sends zero HTTP probes");
    assert.equal(local.connections(), 6, "3 initial + 3 seamless replacements");
    assert.deepEqual(pool.stats(), { created: 6, reused: 3 });
  } finally { pool.destroy(); await close(local.server); }
});

test("expiring warm socket remains usable while replacements are still handshaking", async () => {
  const local = await listen(), pool = new PushTransport(ca); const before = received.length;
  try {
    assert.equal(pool.preconnect(local.endpoint, 1, 260, 170), true);
    await new Promise(resolve => setTimeout(resolve, 120));
    // Trigger replacement and immediately send before waiting for replacement handshake to complete.
    assert.equal(pool.preconnect(local.endpoint, 1, 260, 170), true);
    const result = await pool.measure(agent => send(local.endpoint, agent));
    assert.equal(result.value.statusCode, 201);
    assert.equal(result.connection.preconnected, true);
    assert.equal(result.connection.reused, true, "Uses the still-healthy expiring socket immediately");
    assert.equal(result.connection.setupMs, undefined);
    assert.equal(received.length - before, 1);
  } finally { pool.destroy(); await close(local.server); }
});
