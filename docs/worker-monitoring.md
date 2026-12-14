# Worker monitoring

## Enable offline alerts

Use a monitor independent of the laptop. Create a [Healthchecks.io check](https://healthchecks.io/docs/) with a one-minute period, two minutes of grace, and your preferred email integration. Save its private HTTPS UUID ping URL as `WORKER_HEARTBEAT_URL` in the Ubuntu worker's existing private `backend/.env`. Use the standard hc-ping.com host. Never commit the URL or send it in chat.

Restart the worker once after editing the file. **Verify the first successful ping in Healthchecks** after one to two minutes. A new check needs its initial ping to start monitoring. The worker pings once per minute if it has refreshed its watch list and processed a feed for every active semester in the last 30 seconds. An empty watch list only requires a successful watch refresh. Pings have no course or user payload.

An alert means the last heartbeat is overdue. Possible causes include a power loss, network outage, stalled worker, or failed Rutgers feed. This check cannot verify a push reached a phone. It does not change the registration or delivery path. If needed, pause the check in Healthchecks before intentional downtime.
