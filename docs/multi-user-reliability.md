# Multi-user notification reliability

The persistent Ubuntu worker reads watches in ordered 500-row pages using an ID cursor. The minute fallback uses the same loader. A failed page fails the read rather than treating a partial list as complete.

The worker has a separate, globally bounded pool of 32 in-flight watch operations across semesters. Seat polling does not await push delivery. There is no unbounded in-memory waiting queue: overflow watches remain unclaimed in the database and are reconsidered against the next fresh seat feed. A removed watch still cannot pass the atomic database claim. Worker and fallback claims continue to prevent duplicate sends.

The serverless fallback still awaits its deliveries before returning. Background work there would risk termination when the request finishes.

Database requests involved in persistent delivery have timeouts. A failed task releases its pool slot and is logged; concurrent batch failures do not skip unprocessed recipients. Shutdown drains in-flight work. Heartbeats report the number of occupied delivery slots and task failures.

## Verification

`cd backend && npm run test:push` intercepts all database, Rutgers and push traffic. It does not load credentials, insert synthetic watches, or send actual notifications.

- 500 simulated devices with 10 watches each: all 5,000 watches checked in both worker and fallback; one Rutgers feed per semester per cycle.
- 300 devices watching one opening: 300 distinct sends over 10 bounded batches, no duplicates or omissions.
- 32 intentionally blocked deliveries: another seat check completes while the pool is full.
- Overflow after a seat closes: no stale queued alerts are sent.
- Watch removal during a pending claim: no push is sent.
- Failed individual tasks: other recipients are still attempted.
- Failed pages abort the read; removals before a page cursor do not skip later watches.

These are correctness/load simulations, not proof of support for 500 concurrent real users or a delivery-time promise. Production capacity still depends on database page latency, rate limits, network reliability, provider acceptance times, and phone behavior. The pool is process-local; multiple workers would each have their own concurrency limit, while sharing the database claim protection. A crash after a claim but before sending remains an existing delivery gap; this change does not add a durable delivery outbox.

After publication, the Ubuntu worker needs `git pull --ff-only` and `sudo systemctl restart poll-worker`. No schema change or dependency install is needed. Confirm heartbeats show the new delivery-pool line. Observe real burst acceptance timings and page read latency before inviting substantially more people.
