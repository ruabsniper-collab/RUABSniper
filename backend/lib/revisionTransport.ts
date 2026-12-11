export interface RevisionConnection {
  read(): Promise<string>;
  close(): Promise<void>;
}

export function validRevision(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{32}$/.test(value)) throw new Error("Invalid watch revision");
  return value;
}

/** One persistent read-only connection. A failure uses the existing API in the same check. */
export class RevisionTransport {
  private connection: RevisionConnection | undefined;
  private pending: Promise<string> | undefined;
  private retryAt = 0;
  private closed = false;
  private databaseReads = 0;
  private apiReads = 0;
  private failures = 0;
  private transport: "database" | "api" = "api";

  constructor(private readApi: () => Promise<string>, private open?: () => Promise<RevisionConnection>,
    private now = Date.now, private warn = () => console.warn("[poll-worker] database revision connection unavailable; using API checks, retrying connection in 30 seconds")) {}

  read(): Promise<string> {
    if (this.closed) return Promise.reject(new Error("Revision transport is closed"));
    if (!this.pending) this.pending = this.readFresh().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async readFresh(): Promise<string> {
    if (this.open && this.now() >= this.retryAt) {
      try {
        if (!this.connection) {
          const opened = await this.open();
          if (this.closed) { await opened.close(); throw new Error("Revision transport is closed"); }
          this.connection = opened;
        }
        const revision = validRevision(await this.connection.read());
        if (this.closed) throw new Error("Revision transport is closed");
        this.databaseReads++;
        this.transport = "database";
        return revision;
      } catch {
        const old = this.connection;
        this.connection = undefined;
        this.retryAt = this.now() + 30_000;
        await old?.close().catch(() => {});
        if (this.closed) throw new Error("Revision transport is closed");
        this.failures++;
        this.warn(); // Never print connection errors: driver messages can contain credentials.
      }
    }
    if (this.closed) throw new Error("Revision transport is closed");
    this.transport = "api";
    const revision = validRevision(await this.readApi());
    if (this.closed) throw new Error("Revision transport is closed");
    this.apiReads++;
    return revision;
  }

  stats() {
    return { transport: this.transport, configured: Boolean(this.open), databaseReads: this.databaseReads,
      apiReads: this.apiReads, connectionFailures: this.failures };
  }

  async close() {
    this.closed = true;
    const connection = this.connection;
    this.connection = undefined;
    await connection?.close().catch(() => {});
    await this.pending?.catch(() => {});
  }
}
