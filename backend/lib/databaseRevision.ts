import { Client, type ClientConfig } from "pg";
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { validRevision, type RevisionConnection } from "./revisionTransport.js";

export const REVISION_SQL = "select public.worker_watch_revision() as revision";
export const SESSION_SQL = "set default_transaction_read_only = on; set statement_timeout = '1500ms'; set idle_in_transaction_session_timeout = '2000ms'";

export function databaseRevisionConfig(env: Record<string, string | undefined>): ClientConfig | undefined {
  if (!env.WATCH_DATABASE_PASSWORD_B64) return undefined;
  const encoded = env.WATCH_DATABASE_PASSWORD_B64;
  const password = Buffer.from(encoded, "base64").toString("utf8");
  if (!password || Buffer.from(password).toString("base64") !== encoded) throw new Error("Invalid private database settings");
  const apiHost = new URL(env.SUPABASE_URL ?? "").hostname;
  const ref = apiHost.match(/^([a-z0-9]{20})\.supabase\.co$/)?.[1];
  const host = env.WATCH_DATABASE_HOST ?? "";
  const user = env.WATCH_DATABASE_USER ?? "";
  const direct = ref && host === `db.${ref}.supabase.co` && user === "postgres";
  const pooled = ref && /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host) && user === `postgres.${ref}`;
  if (!direct && !pooled) throw new Error("Invalid private database settings");
  const ca = readFileSync(new URL("../certs/prod-ca-2021.crt", import.meta.url), "utf8");
  const certificate = new X509Certificate(ca);
  if (!certificate.ca || certificate.fingerprint256 !== "80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA") {
    throw new Error("Invalid bundled Supabase certificate");
  }
  // Separate fields prevent URI sslmode options from overriding certificate verification.
  return { host, port: 5432, user, password, database: "postgres", ssl: { ca, rejectUnauthorized: true },
    connectionTimeoutMillis: 2_000, query_timeout: 2_000, keepAlive: true, application_name: "ruab-watch-revision" };
}

export async function openDatabaseRevision(config: ClientConfig, makeClient = (settings: ClientConfig) => new Client(settings)): Promise<RevisionConnection> {
  const client = makeClient(config);
  let broken = false, closed = false;
  client.on("error", () => { broken = true; });
  client.on("end", () => { broken = true; });
  const close = async () => {
    if (closed) return;
    closed = true;
    await client.end().catch(() => {});
  };
  try {
    await client.connect();
    await client.query(SESSION_SQL);
  } catch {
    await close();
    throw new Error("Private database connection failed");
  }
  return { close, read: async () => {
    if (broken || closed) throw new Error("Private database connection unavailable");
    const result = await client.query(REVISION_SQL);
    return validRevision(result.rows[0]?.revision);
  } };
}
