import { Agent, type RequestOptions } from "node:https";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ClientRequest } from "node:http";
import type { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";

export type PushConnectionTiming = { reused: boolean; setupMs?: number; dnsMs?: number; tcpMs?: number; tlsMs?: number; tlsResumed?: boolean };

/** Push-only pool. No probes, extra sends, database reads, or custom TLS validation. */
export class PushTransport extends Agent {
  private attempts = new AsyncLocalStorage<PushConnectionTiming>();
  private created = 0;
  private reused = 0;

  constructor(ca?: string) {
    super({ keepAlive: true, scheduling: "lifo", timeout: 30_000, maxFreeSockets: 32,
      // Delivery concurrency is already bounded by the caller. Do not introduce an agent queue.
      maxSockets: Infinity, maxTotalSockets: Infinity, maxCachedSessions: 100,
      rejectUnauthorized: true, ...(ca ? { ca } : {}) });
  }

  override createConnection(options: RequestOptions, callback?: (err: Error | null, stream: Duplex) => void) {
    const timing = this.attempts.getStore();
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

  stats() { return { created: this.created, reused: this.reused }; }
}
