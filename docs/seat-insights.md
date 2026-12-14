# Seat history and worker monitoring

## Enable history

1. Apply [0003_seat_history.sql](../backend/supabase/migrations/0003_seat_history.sql) once to RUAB's Supabase project before deploying the web build. The migration creates a table, a read policy and a summary function. If the project restricts the Data API, allow the table and function.
2. Update the Ubuntu checkout and add `SEAT_HISTORY_ENABLED=true` to the existing private `backend/.env`. Restart the service with `sudo systemctl restart poll-worker`.
3. Confirm the process is active and check for any batch warnings with `sudo journalctl -u poll-worker -n 30 --no-pager`. In course details, expand Seat openings. The list starts empty and fills only after actual transitions.

The worker reuses the public feed for semesters it already checks. It records section index, semester, observed opening time and optional duration. No student, watch or notification data is stored in history. Startup, semester removal, feed gaps over five seconds and unusually large catalog changes reset the baseline. Brief closures are merged until six seconds of repeated closed observations confirm the close. The elapsed time ends at the first closed observation. The median excludes incomplete intervals. Feed coverage and timing are approximate.

The worker sends at most one nonempty batch of 500 changes per minute during normal operation, retries failed batches, and attempts one final flush on shutdown. It holds up to 5,000 pending changes in memory. A crash or a prolonged outage can lose observations. Records older than 30 days are filtered from reads and pruned daily while running. History adds some Supabase usage. Course pages request summaries only on expansion, in groups of up to 250 indexes. Disable collection independently by removing the environment flag and restarting.

## Enable offline alerts

Use a monitor independent of the laptop. Create a [Healthchecks.io check](https://healthchecks.io/docs/) with a one-minute period, two minutes of grace, and your preferred email integration. Save its private HTTPS UUID ping URL as `WORKER_HEARTBEAT_URL` in the Ubuntu worker's existing private `backend/.env`. Use the standard hc-ping.com host. Never commit the URL or send it in chat.

Restart the worker once after editing the file. **Verify the first successful ping in Healthchecks** after one to two minutes. A new check needs its initial ping to start monitoring. The worker pings once per minute if it has refreshed its watch list and processed a feed for every active semester in the last 30 seconds. An empty watch list only requires a successful watch refresh. Pings have no course or user payload.

An alert means the last heartbeat is overdue. Possible causes include a power loss, network outage, stalled worker, or failed Rutgers feed. This check cannot verify a push reached a phone. It does not change the registration or delivery path. If needed, pause the check in Healthchecks before intentional downtime.
