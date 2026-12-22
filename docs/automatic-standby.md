# Automatic notification backup

The Ubuntu poller stays primary. A separate scheduler must call the deployed Vercel endpoint even if the entire home network goes down. This protects notifications only. It does not reconstruct missing seat history or work around a Rutgers, Vercel, Supabase or push provider outage.

## Activation

1. Apply `backend/supabase/migrations/0005_poll_health.sql` in RUAB's Supabase project. This adds a single private status row and a service-only function. It does not touch watches or seat history.
2. Update Ubuntu to the released commit. Set `POLL_STANDBY=true` in `backend/.env`, restart `poll-worker` and wait 70 seconds. In SQL Editor, run `select public.poll_primary_ready(false);` as the project owner. Expect true. If false, inspect worker logs for stale feeds or failed heartbeats.
3. In Vercel production set `POLL_STANDBY=true` and confirm the existing Supabase service, VAPID and POLL_SECRET settings. Redeploy. Use the same push keys as Ubuntu.
4. Verify or create **one** independent one-minute schedule for `https://ruabsniper.xyz/api/poll` using a private `Authorization: Bearer <POLL_SECRET>` header. Keep job logs private. Replace an existing query-string job instead of duplicating it. Do not put this secret in the app.
5. Check the scheduler's response while Ubuntu is healthy. Expect HTTP 200 with `standby: true` and zero watches read. Alert on non-200 responses. For an end-to-end drill in staging, stop the test worker and verify the endpoint checks test watches after expiry, then stands down after the first successful heartbeat on restart. Do not stop production for a drill.

## Supabase Cron with a separate credential

The `ruab-seat-backup` job checks once a minute and calls Vercel only after a previously recorded Ubuntu heartbeat goes stale. It waits for a first heartbeat and a Vault entry before making any HTTP requests. Use a new random secret as `POLL_BACKUP_SECRET` in Vercel production and put the same value in Supabase Vault as `ruab_poll_secret`. Redeploy Vercel after saving the setting. The backup credential is accepted only in the Authorization header of a `POST` while standby is enabled. Existing `POLL_SECRET` callers can continue using their original credential.

The health check covers watch sync and all active term feeds. Ubuntu renews every 60 seconds when healthy. After 85 seconds without renewal the next scheduled call polls all watches. With a punctual minute scheduler the first backup attempt starts within 145 seconds of the last renewal. Brief openings can be missed. Existing atomic notification claims protect handoff. A failed health lookup defaults to polling. If that persists, investigate promptly to avoid extra database traffic.

At a one-minute cadence the health checks add about 2,880 small database calls per day, plus the Vercel calls. Measure log and egress usage after activation. To revert to primary only, disable the scheduler first and remove the Ubuntu flag, then restart the worker. Removing the Vercel flag alone restores unconditional polling.
