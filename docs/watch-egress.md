# Watch synchronization and database egress

This change is based on the current production worker and does not include the unpublished delivery-recovery columns. It requires the small, read-only SQL function in `docs/sql/watch-bandwidth-revision.sql`, but no extra npm package.

## Cause and approach

A read-only production sample contained 150 watches and 28,698 JSON bytes before transport compression. Downloading the same list several times a second produces substantial traffic even without many active users. Other database, catalog, and application requests also contribute; this is not a complete billing attribution.

The persistent worker now maintains its watch list in memory using the existing Supabase Postgres Changes stream. Inserts, updates and deletes apply immediately. A compact revision check at the existing polling cadence detects even silently missed events, including same-count watch replacements and status-only changes. A changed revision requires a complete snapshot before certifying the local state. It still fetches the live Rutgers seat feed at the existing 250–350 ms target cadence, uses fresh push subscriptions on openings, and requires the same atomic database claim for every alert.

- The initial snapshot is paginated and complete.
- A database-side fingerprint of all watch rows replaces the full watch-response body on unchanged cycles. A revision is remembered only if it was checked before a successful snapshot, so concurrent changes cannot be silently certified as already loaded.
- A full reconciliation runs every 60 seconds while the stream is connected.
- Events arriving during snapshot loading are retained.
- Disconnects, subscription errors, transport loss and reconnects invalidate the mirror. Until synchronization is ready, each poll reads fresh watches exactly as before.
- Malformed events and conflicting database claims force an authoritative refresh.
- Successful claims, released retries and confirmed closures update the local mirror immediately; zero-row or failed operations invalidate it.
- Worker/fallback races still use database compare-and-set. A deleted watch cannot send an alert merely because its delete event was missed.
- Watch snapshots, data bytes and sync mode are visible in heartbeats. Counts are diagnostic JSON bytes, not exact Supabase billable egress.

The one-minute web fallback remains request-scoped and reads its own complete watch list. No private watch or subscription data is saved in public caches or browser assets.

## Verification

Notification tests include mirror/revision-specific checks and end-to-end mocked poller checks for immediate additions, missed changes, closure/reopening, retry recovery, and fallback races. A simulated hour of 12,000 seat cycles with 150 idle watches required 60 full snapshots instead of 12,000: **99.5% fewer full watch-list downloads**, plus a 34-byte revision response per cycle, excluding stream messages and other API traffic. The cadence was not reduced.

The SQL function was installed in RUAB's production database on December 11, 2026. Permission checks confirmed security-invoker execution with an empty search path, denied execution for anon/authenticated, and granted execution for service_role. A live EXPLAIN ANALYZE reported 5.254 ms execution time for the function call.

Seven alternating live API samples per path from the Windows development laptop returned 28,698 JSON bytes for the full watch list versus 34 bytes for the compact response. Median round trips were 203 ms and 202 ms, respectively. This small, variable network sample showed no meaningful latency regression; it is not an Ubuntu benchmark or phone-delivery measurement.

A live read-only check of the complete worker watch source, including the revision safeguard, confirmed subscription readiness and 100 subsequent reads in 23,139 ms: 100 compact checks, zero additional snapshots, 150 rows, realtime mode, and no revision fallback. It did not run the seat poller, change watches or send notifications. The simulated hour's estimated watch-sync JSON reduction, including compact responses, is 99.27%; this excludes stream messages, HTTP overhead and other application traffic.

Realtime is not a durable event log, so it is not used alone to certify unchanged watches. Compact revision checks detect silent changes at the existing cycle cadence, rather than waiting for the periodic reconciliation. A detected connection failure immediately returns to the original fresh-read behavior. Revision errors or a missing SQL function likewise force fresh reads; compact checks are retried after 30 seconds. Production additions/removals should be observed after installation.

During an extended Realtime outage, traffic rises because correctness takes priority over bandwidth savings. Do not treat the simulation as a guarantee of total organization usage below 5 GB. Compare daily Supabase Database/Realtime egress and watch-bandwidth heartbeats after activation; inspect catalog traffic if usage remains high.

## Activation

RUAB's production database already has `docs/sql/watch-bandwidth-revision.sql` installed and verified. For a separate environment, apply that file first. It is security-invoker, executes with an empty search path, and revokes execute privileges from PUBLIC/anon/authenticated; only service_role receives execute access. It changes no watch rows and adds no tables, triggers, or new client privileges. Verify the fingerprint response, anonymous denial and live query timing before publishing to another environment.

After publication, run on Ubuntu:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
sudo systemctl restart poll-worker
sudo journalctl -u poll-worker -n 20 --no-pager
```

Look for `watch sync: realtime connected; reconciling`, followed by a `watch bandwidth` heartbeat with `mode: realtime`, a low snapshot count, and `revisionFallback: false`. There should not be a full watch download for each seat-check iteration. The revision-check count continues increasing at the original cycle cadence. No dependency install is needed.
