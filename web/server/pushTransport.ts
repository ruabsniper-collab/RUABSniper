import { Agent, type RequestOptions } from "node:https";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ClientRequest } from "node:http";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, TLSSocket } from "node:tls";

export type PushConnectionTiming = { reused: boolean; preconnected?: boolean; setupMs?: number; dnsMs?: number; tcpMs?: number; tlsMs?: number; tlsResumed?: boolean };

type PreconnectedEntry = {
  socket: TLSSocket;
  started: number;
  expiresAt: number;
  ready: boolean;
  warmOnly: boolean;
  timer: NodeJS.Timeout;
  cleanup: () => void;
};

const AGENT_IDLE_TIMEOUT_MS = 90_000;
const PRECONNECT_TTL_MS = 10_000;
const MAX_PRECONNECT_PER_HOST = 16;

/** Push-only pool. No probes, extra sends, database reads, or custom TLS validation. */
export class PushTransport extends Agent {
  private attempts = new AsyncLocalStorage<PushConnectionTiming>();
  private preconnected = new Map<string, PreconnectedEntry[]>();
  private freeSocketSince = new WeakMap<Duplex, number>();
  private ca?: string;
  private created = 0;
  private reused = 0;

  constructor(ca?: string) {
    super({ keepAlive: true, scheduling: "lifo", timeout: AGENT_IDLE_TIMEOUT_MS, maxFreeSockets: 32,
      // Delivery concurrency is already bounded by the caller. Do not introduce an agent queue.
      maxSockets: Infinity, maxTotalSockets: Infinity, maxCachedSessions: 100,
      rejectUnauthorized: true, ...(ca ? { ca } : {}) });
    this.ca = ca;
  }

  override keepSocketAlive(socket: Duplex): void {
    // @types/node types this as void, though Node's Agent uses the returned boolean.
    this.freeSocketSince.set(socket, performance.now());
    return super.keepSocketAlive(socket);
  }

  private freeSocketCount(host: string, port: number, minRemainingMs = 0, now = performance.now()): number {
    const prefix = `${host}:${port}:`;
    let count = 0;
    for (const [name, sockets] of Object.entries(this.freeSockets)) {
      if (!name.startsWith(prefix) || !sockets) continue;
      for (const socket of sockets) {
        if (minRemainingMs <= 0) { count++; continue; }
        if (socket.destroyed || !socket.readable || !socket.writable) continue;
        const since = this.freeSocketSince.get(socket);
        if (since !== undefined && AGENT_IDLE_TIMEOUT_MS - (now - since) > minRemainingMs) count++;
      }
    }
    return count;
  }

  private removeEntry(key: string, entry: PreconnectedEntry): void {
    const list = this.preconnected.get(key);
    if (!list) return;
    const index = list.indexOf(entry);
    if (index === -1) return;
    list.splice(index, 1);
    if (list.length === 0) this.preconnected.delete(key);
  }

  /**
   * Start verified TLS handshakes ahead of sends (never sends HTTP data or probes).
   * When `minRemainingMs > 0`, entries expiring within that window are replaced
   * proactively while staying usable until the fresh replacements finish handshaking.
   */
  preconnect(originOrUrl: string, desiredSockets = 1, ttlMs = PRECONNECT_TTL_MS, minRemainingMs = 0): boolean {
    let parsed: URL;
    try { parsed = new URL(originOrUrl); } catch { return false; }
    if (parsed.protocol !== "https:" || !parsed.hostname) return false;
    const host = parsed.hostname;
    const port = parsed.port ? Number(parsed.port) : 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    const key = `${host}:${port}`;
    const target = Math.min(Math.max(1, Math.floor(desiredSockets || 1)), MAX_PRECONNECT_PER_HOST);
    const list = this.preconnected.get(key) ?? [];
    const now = performance.now();
    const lifetime = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : PRECONNECT_TTL_MS;
    const minRemaining = Number.isFinite(minRemainingMs) && minRemainingMs > 0 ? Math.min(minRemainingMs, Math.max(0, lifetime - 1)) : 0;
    const durablePreconnected = minRemaining > 0
      ? list.filter(e => !e.socket.destroyed && e.socket.readable && e.socket.writable && e.expiresAt - now > minRemaining).length
      : list.length;
    const existing = this.freeSocketCount(host, port, minRemaining, now) + durablePreconnected;
    const toOpen = Math.min(target - existing, MAX_PRECONNECT_PER_HOST - list.length);
    if (toOpen <= 0) return false;

    const warmOnly = minRemaining > 0;
    for (let i = 0; i < toOpen; i++) {
      const started = performance.now();
      const socket = tlsConnect({
        host,
        port,
        servername: host,
        rejectUnauthorized: true,
        ...(this.ca ? { ca: this.ca } : {}),
      });
      socket.unref();

      let entry!: PreconnectedEntry;
      const drop = () => {
        const current = this.preconnected.get(key);
        if (!current || !current.includes(entry)) return;
        this.removeEntry(key, entry);
        entry.cleanup();
        if (!socket.destroyed) socket.destroy();
      };
      const onSecure = () => {
        const current = this.preconnected.get(key);
        if (!current || !current.includes(entry)) return;
        entry.ready = true;
        if (warmOnly) {
          const at = performance.now();
          const durableReady = current.filter(e => e.ready && !e.socket.destroyed && e.socket.readable && e.socket.writable && e.expiresAt - at > minRemaining).length;
          if (durableReady + this.freeSocketCount(host, port, minRemaining, at) >= target) {
            // Retire soon-to-expire warm sockets only after enough fresh replacements are ready.
            for (let j = current.length - 1; j >= 0; j--) {
              const old = current[j];
              if (old !== entry && old.warmOnly && old.expiresAt - at <= minRemaining) {
                this.removeEntry(key, old);
                old.cleanup();
                if (!old.socket.destroyed) old.socket.destroy();
              }
            }
          }
        }
      };
      const onEnd = () => drop();
      const onError = () => drop();
      const onClose = () => {
        const current = this.preconnected.get(key);
        if (current && current.includes(entry)) {
          this.removeEntry(key, entry);
          entry.cleanup();
        }
      };
      const timer = setTimeout(drop, lifetime);
      timer.unref();

      const cleanup = () => {
        clearTimeout(timer);
        socket.removeListener("secureConnect", onSecure);
        socket.removeListener("end", onEnd);
        socket.removeListener("error", onError);
        socket.removeListener("close", onClose);
      };

      entry = { socket, started, expiresAt: started + lifetime, ready: false, warmOnly, timer, cleanup };
      socket.once("secureConnect", onSecure);
      socket.once("end", onEnd);
      socket.once("error", onError);
      socket.once("close", onClose);
      list.push(entry);
      this.created++;
    }
    this.preconnected.set(key, list);
    return true;
  }

  private takePreconnected(options: RequestOptions): PreconnectedEntry | undefined {
    const host = typeof options.host === "string" ? options.host : typeof options.hostname === "string" ? options.hostname : "";
    const port = options.port ? Number(options.port) : 443;
    if (!host || !Number.isInteger(port)) return undefined;
    if (options.servername && options.servername !== host) return undefined;
    if (options.localAddress) return undefined;
    const key = `${host}:${port}`;
    const list = this.preconnected.get(key);
    if (!list || list.length === 0) return undefined;
    while (list.length > 0) {
      // Prefer the freshest healthy socket whose TLS handshake has completed; otherwise take the oldest in-flight one.
      let readyIndex = -1;
      let bestExpiresAt = -Infinity;
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (e.ready && !e.socket.destroyed && e.socket.readable && e.socket.writable && e.expiresAt > bestExpiresAt) {
          readyIndex = i;
          bestExpiresAt = e.expiresAt;
        }
      }
      const index = readyIndex !== -1 ? readyIndex : 0;
      const [entry] = list.splice(index, 1);
      if (list.length === 0) this.preconnected.delete(key);
      entry.cleanup();
      if (!entry.socket.destroyed && entry.socket.readable && entry.socket.writable) {
        entry.socket.ref();
        return entry;
      }
      if (!entry.socket.destroyed) entry.socket.destroy();
    }
    return undefined;
  }

  override createConnection(options: RequestOptions, callback?: (err: Error | null, stream: Duplex) => void) {
    const timing = this.attempts.getStore();
    const pre = this.takePreconnected(options);
    if (pre) {
      this.reused++;
      if (timing) {
        timing.preconnected = true;
        if (pre.ready) {
          timing.reused = true;
          timing.tlsResumed = pre.socket.isSessionReused();
        } else {
          const handoffAt = performance.now();
          pre.socket.once("secureConnect", () => {
            const securedAt = performance.now();
            timing.setupMs = Math.max(0, Math.round(securedAt - handoffAt));
            timing.tlsResumed = pre.socket.isSessionReused();
          });
        }
      }
      if (callback) {
        callback(null, pre.socket);
      }
      return pre.socket;
    }

    const started = performance.now();
    this.created++;
    const socket = super.createConnection(options, callback);
    if (timing && socket instanceof TLSSocket) {
      let resolvedAt = started, connectedAt = started;
      socket.once("lookup", () => {
        resolvedAt = performance.now(); timing.dnsMs = Math.max(0, Math.round(resolvedAt - started));
      });
      socket.once("connect", () => {
        connectedAt = performance.now(); timing.tcpMs = Math.max(0, Math.round(connectedAt - resolvedAt));
      });
      socket.once("secureConnect", () => {
        const securedAt = performance.now();
        timing.setupMs = Math.max(0, Math.round(securedAt - started));
        timing.tlsMs = Math.max(0, Math.round(securedAt - connectedAt));
        timing.tlsResumed = socket.isSessionReused();
      });
    }
    return socket;
  }

  override reuseSocket(socket: Duplex, request: ClientRequest): void {
    this.reused++;
    const timing = this.attempts.getStore();
    if (timing) timing.reused = true;
    super.reuseSocket(socket, request);
  }

  async measure<T>(work: (agent: Agent) => Promise<T>): Promise<{ value: T; connection: PushConnectionTiming }> {
    const connection: PushConnectionTiming = { reused: false };
    const value = await this.attempts.run(connection, () => work(this));
    return { value, connection };
  }

  override destroy(): void {
    for (const list of this.preconnected.values()) {
      for (const entry of list) {
        entry.cleanup();
        if (!entry.socket.destroyed) entry.socket.destroy();
      }
    }
    this.preconnected.clear();
    super.destroy();
  }

  stats() { return { created: this.created, reused: this.reused }; }
}
