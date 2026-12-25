import { Agent, type RequestOptions } from "node:https";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ClientRequest } from "node:http";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, TLSSocket } from "node:tls";

export type PushConnectionTiming = { reused: boolean; preconnected?: boolean; setupMs?: number; dnsMs?: number; tcpMs?: number; tlsMs?: number; tlsResumed?: boolean };

type PreconnectedEntry = {
  socket: TLSSocket;
  started: number;
  ready: boolean;
  timer: NodeJS.Timeout;
  cleanup: () => void;
};

const PRECONNECT_TTL_MS = 10_000;

/** Push-only pool. No probes, extra sends, database reads, or custom TLS validation. */
export class PushTransport extends Agent {
  private attempts = new AsyncLocalStorage<PushConnectionTiming>();
  private preconnected = new Map<string, PreconnectedEntry>();
  private ca?: string;
  private created = 0;
  private reused = 0;

  constructor(ca?: string) {
    super({ keepAlive: true, scheduling: "lifo", timeout: 30_000, maxFreeSockets: 32,
      // Delivery concurrency is already bounded by the caller. Do not introduce an agent queue.
      maxSockets: Infinity, maxTotalSockets: Infinity, maxCachedSessions: 100,
      rejectUnauthorized: true, ...(ca ? { ca } : {}) });
    this.ca = ca;
  }

  private hasFreeSocket(host: string, port: number): boolean {
    const prefix = `${host}:${port}:`;
    for (const [name, sockets] of Object.entries(this.freeSockets)) {
      if (name.startsWith(prefix) && sockets && sockets.length > 0) return true;
    }
    return false;
  }

  /** Start a verified TLS handshake ahead of a send (never sends HTTP data or probes). */
  preconnect(originOrUrl: string): boolean {
    let parsed: URL;
    try { parsed = new URL(originOrUrl); } catch { return false; }
    if (parsed.protocol !== "https:" || !parsed.hostname) return false;
    const host = parsed.hostname;
    const port = parsed.port ? Number(parsed.port) : 443;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    const key = `${host}:${port}`;
    if (this.hasFreeSocket(host, port) || this.preconnected.has(key)) return false;

    const started = performance.now();
    const socket = tlsConnect({
      host,
      port,
      servername: host,
      rejectUnauthorized: true,
      ...(this.ca ? { ca: this.ca } : {}),
    });
    socket.unref();

    const drop = () => {
      const current = this.preconnected.get(key);
      if (!current || current.socket !== socket) return;
      this.preconnected.delete(key);
      current.cleanup();
      if (!socket.destroyed) socket.destroy();
    };
    const onSecure = () => {
      const current = this.preconnected.get(key);
      if (current && current.socket === socket) current.ready = true;
    };
    const onError = () => drop();
    const onClose = () => {
      const current = this.preconnected.get(key);
      if (current && current.socket === socket) {
        this.preconnected.delete(key);
        current.cleanup();
      }
    };
    const timer = setTimeout(drop, PRECONNECT_TTL_MS);
    timer.unref();

    const cleanup = () => {
      clearTimeout(timer);
      socket.removeListener("secureConnect", onSecure);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
    };

    socket.once("secureConnect", onSecure);
    socket.once("error", onError);
    socket.once("close", onClose);
    this.preconnected.set(key, { socket, started, ready: false, timer, cleanup });
    this.created++;
    return true;
  }

  private takePreconnected(options: RequestOptions): PreconnectedEntry | undefined {
    const host = typeof options.host === "string" ? options.host : typeof options.hostname === "string" ? options.hostname : "";
    const port = options.port ? Number(options.port) : 443;
    if (!host || !Number.isInteger(port)) return undefined;
    if (options.servername && options.servername !== host) return undefined;
    if (options.localAddress) return undefined;
    const key = `${host}:${port}`;
    const entry = this.preconnected.get(key);
    if (!entry) return undefined;
    this.preconnected.delete(key);
    entry.cleanup();
    if (entry.socket.destroyed) return undefined;
    entry.socket.ref();
    return entry;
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
    for (const entry of this.preconnected.values()) {
      entry.cleanup();
      if (!entry.socket.destroyed) entry.socket.destroy();
    }
    this.preconnected.clear();
    super.destroy();
  }

  stats() { return { created: this.created, reused: this.reused }; }
}
