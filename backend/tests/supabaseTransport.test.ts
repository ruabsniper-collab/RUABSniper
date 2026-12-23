import assert from "node:assert/strict";
import test from "node:test";
import { Agent, createServer, globalAgent, request, type Server } from "node:https";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { SupabaseTransport } from "../lib/supabaseTransport.js";

const ca = readFileSync(new URL("./fixtures/push-tls/cert.pem", import.meta.url), "utf8");
const key = readFileSync(new URL("./fixtures/push-tls/key.pem", import.meta.url), "utf8");

async function listen() {
  let connections = 0;
  let requests = 0;
  const server = createServer({ key, cert: ca }, (req, res) => {
    requests++;
    const chunks: Buffer[] = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      if (req.url === "/stall") return;
      if (req.url === "/reset") { req.socket.destroy(); return; }
      if (req.url === "/empty") { res.writeHead(204); res.end(); return; }
      if (req.url === "/gzip") {
        const compressed = gzipSync(Buffer.from(JSON.stringify({ ok: true, method: req.method })));
        res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip" });
        res.end(compressed);
        return;
      }
      if (req.url === "/br") {
        const compressed = brotliCompressSync(Buffer.from(JSON.stringify({ ok: true, encoding: "br" })));
        res.writeHead(200, { "content-type": "application/json", "content-encoding": "br" });
        res.end(compressed);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ method: req.method, path: req.url, body: body ? JSON.parse(body) : null }));
    });
  });
  server.keepAliveTimeout = 60_000;
  server.on("secureConnection", () => { connections++; });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, origin, connections: () => connections, requests: () => requests };
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

function sendRaw(url: string, agent: Agent) {
  return new Promise<void>((resolve, reject) => {
    const req = request(url, { agent, method: "GET" }, res => { res.resume(); res.on("end", resolve); });
    req.on("error", reject);
    req.end();
  });
}

test("SupabaseTransport reuses TLS sockets after the default 5s pool expires with zero extra requests", async () => {
  const local = await listen();
  const pool = new SupabaseTransport(ca);
  const pooledFetch = pool.createFetch(local.origin);
  const baseline = new Agent({ ...globalAgent.options, keepAlive: true, timeout: 5_000, ca, rejectUnauthorized: true });
  try {
    const cold = await pool.measure(() => pooledFetch(`${local.origin}/claim`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ last_status: true }),
    }));
    assert.equal(cold.value.status, 200);
    assert.deepEqual(await cold.value.json(), { method: "PATCH", path: "/claim", body: { last_status: true } });
    assert.equal(cold.connection.reused, false);
    assert.equal(typeof cold.connection.setupMs, "number");
    assert.equal(typeof cold.connection.tcpMs, "number");
    assert.equal(typeof cold.connection.tlsMs, "number");

    await sendRaw(`${local.origin}/claim`, baseline);
    assert.equal(local.connections(), 2);

    await new Promise(resolve => setTimeout(resolve, 5_300));

    await sendRaw(`${local.origin}/claim`, baseline);
    const warm = await pool.measure(() => pooledFetch(`${local.origin}/claim`));
    assert.equal(warm.value.status, 200);
    assert.equal(warm.connection.reused, true);
    assert.equal(warm.connection.setupMs, undefined);
    assert.equal(local.connections(), 3, "Baseline reconnected while SupabaseTransport reused its TLS socket");
    assert.deepEqual(pool.stats(), { created: 1, reused: 1 });
    assert.equal(local.requests(), 4, "Zero probes or extra requests sent");
  } finally {
    pool.destroy();
    baseline.destroy();
    await close(local.server);
  }
});

test("32 concurrent Supabase REST calls stay parallel and reuse all connections on the next burst", async () => {
  const local = await listen();
  const pool = new SupabaseTransport(ca);
  const pooledFetch = pool.createFetch(local.origin);
  try {
    const first = await Promise.all(Array.from({ length: 32 }, (_, i) =>
      pool.measure(() => pooledFetch(`${local.origin}/item/${i}`))));
    assert.ok(first.every(r => r.value.status === 200 && !r.connection.reused));
    const second = await Promise.all(Array.from({ length: 32 }, (_, i) =>
      pool.measure(() => pooledFetch(`${local.origin}/item/${i}`))));
    assert.ok(second.every(r => r.value.status === 200 && r.connection.reused));
    assert.deepEqual(pool.stats(), { created: 32, reused: 32 });
    assert.equal(local.connections(), 32);
    assert.equal(local.requests(), 64);
  } finally {
    pool.destroy();
    await close(local.server);
  }
});

test("handles 204, gzip, brotli, abort signals, closed idle sockets, and skips non-matching origins", async () => {
  const local = await listen();
  const pool = new SupabaseTransport(ca);
  let fallbackCalls = 0;
  const fallback: typeof fetch = async () => {
    fallbackCalls++;
    return new Response(JSON.stringify({ fallback: true }), { status: 200 });
  };
  const pooledFetch = pool.createFetch(local.origin, fallback);
  try {
    const empty = await pooledFetch(`${local.origin}/empty`, { method: "DELETE" });
    assert.equal(empty.status, 204);

    const gz = await pooledFetch(`${local.origin}/gzip`);
    assert.deepEqual(await gz.json(), { ok: true, method: "GET" });
    assert.equal(gz.headers.get("content-encoding"), null);

    const br = await pooledFetch(`${local.origin}/br`);
    assert.deepEqual(await br.json(), { ok: true, encoding: "br" });
    assert.equal(br.headers.get("content-encoding"), null);

    const other = await pooledFetch("https://other.example.test/x");
    assert.deepEqual(await other.json(), { fallback: true });
    assert.equal(fallbackCalls, 1);

    await assert.rejects(
      pooledFetch(`${local.origin}/stall`, { signal: AbortSignal.timeout(100) }),
      error => error instanceof Error,
    );
    const beforeReset = local.requests();
    await assert.rejects(pooledFetch(`${local.origin}/reset`));
    assert.equal(local.requests(), beforeReset + 1, "No hidden automatic retry on reset");

    local.server.closeIdleConnections();
    await new Promise(resolve => setTimeout(resolve, 40));
    const reconnected = await pool.measure(() => pooledFetch(`${local.origin}/after-close`));
    assert.equal(reconnected.value.status, 200);
    assert.equal(reconnected.connection.reused, false);
  } finally {
    pool.destroy();
    await close(local.server);
  }
});

test("TLS certificate and hostname validation remain enforced", async () => {
  const local = await listen();
  const untrusted = new SupabaseTransport();
  const trusted = new SupabaseTransport(ca);
  try {
    await assert.rejects(untrusted.createFetch(local.origin)(`${local.origin}/claim`), /self-signed certificate/);
    await assert.rejects(new Promise((resolve, reject) => {
      const req = request(`${local.origin}/claim`, { agent: trusted, servername: "wrong.example", timeout: 1000 }, resolve);
      req.on("error", reject);
      req.end();
    }), /Hostname\/IP does not match certificate/);
    assert.equal(untrusted.options.rejectUnauthorized, true);
    assert.equal(trusted.options.rejectUnauthorized, true);
  } finally {
    untrusted.destroy();
    trusted.destroy();
    await close(local.server);
  }
});
