import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { databaseRevisionConfig, openDatabaseRevision } from "../lib/databaseRevision.js";
import { savePrivateDatabaseEnv } from "../lib/privateDatabaseEnv.js";
import { validRevision } from "../lib/revisionTransport.js";
import { checkRevisionSpeed } from "../lib/revisionSpeedCheck.js";

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Interactive terminal required");
  const ref = new URL(process.env.SUPABASE_URL ?? "").hostname.match(/^([a-z0-9]{20})\.supabase\.co$/)?.[1];
  if (!ref || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("Existing backend configuration required");
  // This host was verified in RUAB's Connect > Session pooler panel.
  const host = process.env.WATCH_DATABASE_HOST ?? "aws-0-us-west-2.pooler.supabase.com";
  console.log(`Testing a private, encrypted connection to ${host} for project ${ref}.`);
  console.log("This checks watch revisions only. It does not run the sniper or send notifications.");
  let muted = false;
  const output = new Writable({ write(chunk, _encoding, done) { if (!muted) process.stdout.write(chunk); done(); } });
  const input = createInterface({ input: process.stdin, output, terminal: true });
  const cancelled = new AbortController();
  input.on("SIGINT", () => cancelled.abort());
  input.on("close", () => cancelled.abort());
  let password: string;
  try {
    const answer = input.question("Supabase database password (hidden while typing): ", { signal: cancelled.signal });
    muted = true;
    password = await answer;
  } finally { input.close(); muted = false; process.stdout.write("\n"); }
  if (!password) throw new Error("Database password required");
  const settings = { WATCH_DATABASE_HOST: host, WATCH_DATABASE_USER: `postgres.${ref}`,
    WATCH_DATABASE_PASSWORD_B64: Buffer.from(password).toString("base64") };
  const config = databaseRevisionConfig({ ...process.env, ...settings });
  if (!config) throw new Error("Private connection configuration required");
  const database = await openDatabaseRevision(config);
  try {
    const api = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const readApi = async () => {
      const { data, error } = await api.rpc("worker_watch_revision").abortSignal(AbortSignal.timeout(10_000));
      if (error) throw new Error("Existing API check failed");
      return validRevision(data);
    };
    const speed = await checkRevisionSpeed(() => database.read(), readApi);
    console.log(`Median revision checks: database ${Math.round(speed.databaseMs)} ms; existing API ${Math.round(speed.apiMs)} ms.`);
    if (!speed.activate) {
      console.log("The database path was slower in this short check. Settings were not changed; try setup again later.");
      process.exitCode = 1;
      return;
    }
    await savePrivateDatabaseEnv(fileURLToPath(new URL("../.env", import.meta.url)), settings);
    console.log("Private settings saved. Restart poll-worker to activate the lower-log connection.");
  } finally { await database.close(); }
}

main().catch(() => {
  // Do not print driver errors, connection strings, or the password.
  console.error("Setup did not complete. Check the database password and connection, then retry. No new settings were saved.");
  process.exitCode = 1;
});
