import { Agent, request as httpsRequest, type RequestOptions } from "node:https";
import { AsyncLocalStorage } from "node:async_hooks";
import type { ClientRequest } from "node:http";
import type { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

export type ConnectionTiming = {
  reused: boolean;
  setupMs?: number;
  dnsMs?: number;
  tcpMs?: number;
  tlsMs?: number;
  tlsResumed?: boolean;
};

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

type SupportedBody = string | URLSearchParams | ArrayBuffer | ArrayBufferView | null | undefined;

function isSupportedBody(body: RequestInit["body"]): boolean {
  return body == null ||
    typeof body === "string" ||
    body instanceof URLSearchParams ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body);
}

function encodeBody(body: SupportedBody): Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

/**
 * Dedicated keep-alive HTTPS pool for Supabase REST calls in the persistent worker.
 * Node's default fetch (undici) drops idle sockets after ~4s, so almost every seat
 * opening otherwise pays a fresh DNS/TCP/TLS handshake on both the atomic claim
 * and the fresh push_subscriptions lookup. No probes, pings, extra sends, or
 * automatic retries are introduced.
 */
export class SupabaseTransport extends Agent {
  private attempts = new AsyncLocalStorage<ConnectionTiming>();
  private created = 0;
  private reused = 0;

  constructor(ca?: string) {
    super({
      keepAlive: true,
      scheduling: "lifo",
      timeout: 30_000,
      maxFreeSockets: 32,
      maxSockets: Infinity,
      maxTotalSockets: Infinity,
      maxCachedSessions: 100,
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    });
  }

  override createConnection(options: RequestOptions, callback?: (err: Error | null, stream: Duplex) => void) {
    const timing = this.attempts.getStore();
    const started = performance.now();
    this.created++;
    const socket = super.createConnection(options, callback);
    if (timing && socket instanceof TLSSocket) {
      let resolvedAt = started;
      let connectedAt = started;
      socket.once("lookup", () => {
        resolvedAt = performance.now();
        timing.dnsMs = Math.max(0, Math.round(resolvedAt - started));
      });
      socket.once("connect", () => {
        connectedAt = performance.now();
        timing.tcpMs = Math.max(0, Math.round(connectedAt - resolvedAt));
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

  async measure<T>(work: () => PromiseLike<T>): Promise<{ value: T; connection: ConnectionTiming }> {
    const connection: ConnectionTiming = { reused: false };
    const value = await this.attempts.run(connection, () => work());
    return { value, connection };
  }

  stats() {
    return { created: this.created, reused: this.reused };
  }

  createFetch(targetOrigin: string, fallbackFetch: typeof fetch = (...args) => globalThis.fetch(...args)): typeof fetch {
    return async (input, init) => {
      let url: URL;
      let method: string;
      let headers: Headers;
      let signal: AbortSignal | undefined;
      let rawBody: SupportedBody;

      if (input instanceof Request) {
        url = new URL(input.url);
        if (url.protocol !== "https:" || url.origin !== targetOrigin) return fallbackFetch(input, init);
        method = (init?.method ?? input.method).toUpperCase();
        headers = new Headers(input.headers);
        if (init?.headers) new Headers(init.headers).forEach((value, key) => headers.set(key, value));
        signal = init?.signal ?? input.signal;
        if (init && "body" in init) {
          if (!isSupportedBody(init.body)) return fallbackFetch(input, init);
          rawBody = init.body as SupportedBody;
        } else if (input.body) {
          rawBody = await input.arrayBuffer();
        }
      } else {
        url = new URL(String(input));
        if (url.protocol !== "https:" || url.origin !== targetOrigin) return fallbackFetch(input, init);
        if (init?.body !== undefined && !isSupportedBody(init.body)) return fallbackFetch(input, init);
        method = (init?.method ?? "GET").toUpperCase();
        headers = new Headers(init?.headers);
        signal = init?.signal ?? undefined;
        rawBody = init?.body as SupportedBody;
      }

      if (signal?.aborted) {
        throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
      }

      const body = encodeBody(rawBody);
      const outgoingHeaders: Record<string, string> = {};
      headers.forEach((value, key) => { outgoingHeaders[key] = value; });
      if (!("accept-encoding" in outgoingHeaders)) {
        outgoingHeaders["accept-encoding"] = "gzip, deflate, br";
      }
      if (body && !("content-length" in outgoingHeaders)) {
        outgoingHeaders["content-length"] = String(body.byteLength);
      }

      return new Promise<Response>((resolve, reject) => {
        const req = httpsRequest(
          url,
          { method, headers: outgoingHeaders, agent: this, signal },
          res => {
            const status = res.statusCode ?? 500;
            const statusText = res.statusMessage ?? "";
            const responseHeaders = new Headers();
            for (const [key, value] of Object.entries(res.headers)) {
              if (value === undefined) continue;
              if (Array.isArray(value)) {
                for (const item of value) responseHeaders.append(key, item);
              } else {
                responseHeaders.set(key, value);
              }
            }

            const encoding = res.headers["content-encoding"]?.toLowerCase().trim();
            const isNullBody = NULL_BODY_STATUSES.has(status) || method === "HEAD";
            let stream: NodeJS.ReadableStream = res;
            if (!isNullBody && encoding) {
              if (encoding === "gzip" || encoding === "x-gzip") {
                stream = res.pipe(createGunzip());
                responseHeaders.delete("content-encoding");
                responseHeaders.delete("content-length");
              } else if (encoding === "deflate") {
                stream = res.pipe(createInflate());
                responseHeaders.delete("content-encoding");
                responseHeaders.delete("content-length");
              } else if (encoding === "br") {
                stream = res.pipe(createBrotliDecompress());
                responseHeaders.delete("content-encoding");
                responseHeaders.delete("content-length");
              }
            }

            if (isNullBody) {
              res.resume();
              resolve(new Response(null, { status, statusText, headers: responseHeaders }));
              return;
            }

            const chunks: Buffer[] = [];
            stream.on("data", chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
            stream.on("end", () => {
              resolve(new Response(Buffer.concat(chunks), { status, statusText, headers: responseHeaders }));
            });
            stream.on("error", reject);
            if (stream !== res) res.on("error", reject);
          },
        );
        req.on("error", reject);
        if (body && body.byteLength > 0) req.write(body);
        req.end();
      });
    };
  }
}
