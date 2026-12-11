# Lower-log watch revision checks

## Measured cause

On December 11, 2026, two read-only queries in RUAB's signed-in Logs Explorer measured the preceding hour. The first returned 23,717,354 estimated content bytes across 9,616 API gateway events, versus 21,956 across 21 Postgres events, 13,557 across 19 Realtime events, and 4,529 across 11 PostgREST events. These are `length(event_message) + length(toJSONString(log_attributes))` estimates, not the official ingestion byte meter.

A subsequent route aggregation returned 5,891 successful `/rest/v1/rpc/worker_watch_revision` events totaling 14,034,630 estimated content bytes and 3,433 successful `/rest/v1/watches` events totaling 8,776,011. This hour straddled deployment of the previous watch bandwidth fixes, so it mixes old full-list and newer compact polling. It is not a steady-state forecast. The dominant problem is request logging at the API gateway, not application console output.

A read-only database settings check returned `log_connections=off`, `log_disconnections=off`, `log_min_duration_statement=-1`, `log_min_messages=warning`, and `log_statement=ddl`. No extra logging overrides were found on postgres/service_role/authenticator. No logging settings were changed. Disabling diagnostic logging would not address the dominant gateway traffic.

## Change

The Ubuntu worker can call the same `public.worker_watch_revision()` through one persistent PostgreSQL connection. This removes the per-cycle revision request from the HTTP API gateway. The compact fingerprint is still checked on every seat cycle; the Rutgers polling cadence, immediate change invalidation, full snapshot reconciliation, atomic claims and fresh push subscription rules stay the same. This does not change the browser application or the serverless fallback.

The connection uses certificate-verified TLS with Supabase's bundled official root CA, explicit connection fields, a fixed project-matching username, one read-only database session, bounded connection/query/statement deadlines, and no user-provided SQL. The CA's provenance and pinned fingerprint are in `backend/certs/README.md`. A failed connection or invalid result uses the existing API in the same check and retries the database connection after 30 seconds. Failure of both paths still forces the existing fresh-watch fallback; it never certifies stale data. There is one in-flight revision check, no growing query queue, no automatic database restart, and no new role or schema migration.

Database errors are reported without driver messages or credentials. Heartbeats include `revisionConnection` with transport, configured status, successful database/API read counts and connection-failure count. Local Ubuntu console logs are not uploaded to Supabase by this change. PostgreSQL errors and existing platform diagnostics remain available. Native database traffic still contributes shared-pooler egress; this is a reduction in gateway request logging, not free/unmetered network traffic.

## Setup and activation

The verified RUAB IPv4 session pooler is `aws-0-us-west-2.pooler.supabase.com:5432`, with user `postgres.skibbcgdkvcaxgnedvxw` and database `postgres`. The user enters their existing database password directly on Ubuntu, with input hidden. Do not paste it into chat or include it in commands, screenshots, logs or source control. No password reset is necessary for this implementation.

After publication:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
npm ci
npm run setup:watch-database && sudo systemctl restart poll-worker
sleep 30
sudo journalctl -u poll-worker -n 20 --no-pager
```

Setup opens only read-only connections and makes six compact revision reads through each path: one warm-up and five alternating timed samples. It saves settings only if the native database path's median is no slower than the existing API. A short check is not a universal latency guarantee; compare actual worker cycle times after activation. Invalid credentials, connection errors or a slower measurement leave the previous configuration unchanged and return a nonzero exit code, so the chained restart is skipped.

The private `.env` update preserves unrelated values, refuses non-regular files, uses an atomic rename and owner-only Unix permissions, and refuses to overwrite a concurrent edit. `WATCH_DATABASE_PASSWORD_B64` is merely base64-encoded to avoid shell/dotenv quoting errors; it is not encrypted and must be protected as a database password. Its file stays ignored by Git. The session is read-only, but the existing postgres credential remains privileged and should stay only on the trusted server.

Confirm `revisionConnection.transport` is `database`, `databaseReads` is increasing, `apiReads` is normally zero, `revisionFallback` is false and mode is realtime. The legacy `revisionResponseBytes` counter estimates JSON-equivalent revision payloads; it is not exact PostgreSQL wire or billable egress. If the database path is not configured or fails, the worker keeps its API path and logging savings do not apply to those fallback requests.

## Verification and limits

Automated tests exercise 12,000 sequential fresh checks over one connection without any revision API calls; silent watch changes still trigger the next check's authoritative refresh. Other tests cover failures, reconnect backoff, invalid responses, simultaneous readers, shutdown during connection setup, read-only session initialization, TLS/configuration guards, private atomic environment writes and the latency activation gate. Existing alert, overload and worker/fallback race tests remain required.

Live credential-free probes verified TLS 1.3 against the observed Supabase pooler with the official CA and rejected an incorrect hostname. The default Node trust store alone failed to trust Supabase's private CA, which is why the official root is bundled. No database credentials, startup authentication messages or SQL were sent by these probes. This tested the Windows development network, not Rutgers Wi-Fi.

Authenticated reads and real query latency cannot be verified against RUAB or activated until the user enters the password on Ubuntu. Measure API gateway request counts over a bounded post-activation window, then observe the actual daily ingestion meter. Do not promise a total-account percentage or compliance with the 1 GB monthly log quota from mocked connection tests or a mixed pre/post-deployment hour. At a 31-day allowance, 1 GB averages about 32 MB/day.

References: [Supabase connection methods](https://supabase.com/docs/guides/database/connecting-to-postgres), [log ingestion](https://supabase.com/docs/guides/platform/manage-your-usage/logs-ingest), [node-postgres TLS](https://node-postgres.com/features/ssl).
