import { supabaseAdmin } from "./supabaseAdmin.js";
import { loadWatches, type WatchRow } from "./pollOnce.js";
import { WatchMirror, WATCH_RECONCILE_MS } from "./watchMirror.js";
import { WatchRevision } from "./watchRevision.js";
import { RevisionTransport } from "./revisionTransport.js";
import { databaseRevisionConfig, openDatabaseRevision } from "./databaseRevision.js";

function validRow(value: Record<string, unknown>): value is WatchRow & Record<string, unknown> {
  return typeof value.id === "string" && typeof value.device_id === "string" &&
    Number.isInteger(value.term_year) && Number.isInteger(value.term_code) && typeof value.index_number === "string" &&
    typeof value.last_status === "boolean" && (value.notified_at === null || typeof value.notified_at === "string");
}

export function createWorkerWatches() {
  const mirror = new WatchMirror<WatchRow>(loadWatches, Date.now, WATCH_RECONCILE_MS);
  let retryRevisionAt = 0;
  let streamReady = false;
  let databaseConfig: ReturnType<typeof databaseRevisionConfig>;
  try { databaseConfig = databaseRevisionConfig(process.env); }
  catch { console.warn("[poll-worker] private database settings invalid; using API revision checks"); }
  const transport = new RevisionTransport(async () => {
    const { data, error } = await supabaseAdmin.rpc("worker_watch_revision").abortSignal(AbortSignal.timeout(10_000));
    if (error) throw error;
    if (typeof data !== "string" || !/^[a-f0-9]{32}$/.test(data)) throw new Error("Invalid watch revision");
    return data;
  }, databaseConfig ? () => openDatabaseRevision(databaseConfig!) : undefined);
  const revision = new WatchRevision(() => transport.read(), async () => { mirror.invalidate(); await mirror.read(); });
  const channel = supabaseAdmin.channel("poll-worker-watches").on("postgres_changes", {
    event: "*", schema: "public", table: "watches",
  }, payload => {
    // Stream delivery can lag a database snapshot. Require an authoritative
    // read even if this event's database revision was already observed.
    revision.invalidate();
    mirror.invalidate();
    if (payload.eventType === "DELETE" && typeof payload.old.id === "string") mirror.remove(payload.old.id);
    else if (payload.eventType !== "DELETE" && validRow(payload.new)) mirror.put(payload.new);
    else mirror.invalidate(); // Never silently trust a malformed or partial stream event.
  }).subscribe(status => {
    revision.invalidate();
    streamReady = status === "SUBSCRIBED";
    mirror.setConnected(status === "SUBSCRIBED");
    console.log(`[poll-worker] watch sync: ${status === "SUBSCRIBED" ? "realtime connected; reconciling" : `${status}; fresh-read fallback`}`);
  });
  const source = {
    read: async () => {
      if (!streamReady || !supabaseAdmin.realtime.isConnected()) {
        mirror.setConnected(false);
        return mirror.read();
      }
      if (Date.now() >= retryRevisionAt) {
        try { await revision.check(); }
        catch {
          // Preserve the original fresh-read behavior if SQL is missing or a revision cannot be verified.
          retryRevisionAt = Date.now() + 30_000;
          console.warn("[poll-worker] revision check unavailable; using fresh reads, retrying compact checks in 30 seconds");
        }
      }
      if (Date.now() < retryRevisionAt) mirror.invalidate();
      return mirror.read();
    },
    put: (row: WatchRow) => mirror.put(row),
    invalidate: () => mirror.invalidate(),
  };
  return { mirror, source, stats: () => ({ ...mirror.stats(), revisionChecks: revision.checks,
    revisionResponseBytes: revision.checks * 34, revisionFallback: Date.now() < retryRevisionAt, reconcileMs: WATCH_RECONCILE_MS,
    revisionConnection: transport.stats() }),
    close: async () => { await transport.close(); await supabaseAdmin.removeChannel(channel); supabaseAdmin.realtime.disconnect(); } };
}
