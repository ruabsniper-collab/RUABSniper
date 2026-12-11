# Notification performance

The persistent Ubuntu worker targets cycle starts every 0.25–0.35 seconds when work fits, including request time. Checks remain sequential; a long cycle waits at least 100 ms before the next one. Failed feeds retain exponential backoff and jitter. Rutgers Retry-After instructions take priority, including when only one semester fails. This is a detection target, not a guarantee of phone delivery within that interval.

Ubuntu logs after installing the previous one-second worker showed recent cycles of 132–138 ms and an observed maximum of 934 ms. A 250 ms target accommodates those fast cycles; cycles near 270 ms take at least 370 ms including the minimum rest. Relative to the previous 500–600 ms target, average polling wait can fall by roughly 125 ms when checks fit and openings occur uniformly between checks. Actual gains need follow-up laptop logs; this is not a proven universal minimum.

After the first cycle, known semesters' feeds start alongside the verified watch-source read instead of waiting for it. The persistent worker's in-memory watches use Realtime plus a compact database revision check every cycle; see `watch-egress.md` for authoritative refresh and failure behavior. Subscriptions and live seat feeds are not cached across cycles. Newly watched semesters are fetched in the same cycle; removed watches cannot notify from an old list because every send still requires a matching atomic database claim. Prefetched requests settle before the next cycle, even if their semester is no longer watched. Heartbeats include cycle duration, average duration and maximum duration so an overloaded or slow connection is visible.

Heartbeats also report watch-list read time and the slowest semester-feed read time. Opening attempts that own the delivery claim emit `[alert-timing]` records with queue, claim, label, subscription and push-request durations. `totalMs` starts after both the fresh watch list and semester feed are available. Lookup stages run concurrently, so their durations should not be added together. An `accepted` outcome means the push provider accepted the request; it does not measure arrival on the phone. No phone-delivery telemetry, subscription keys, endpoint or device ID is added to these records.

Each semester's opening alerts proceed as soon as its feed arrives; a slower semester does not hold them up. Up to sixteen watches per semester are handled concurrently, so eight slow recipients no longer block a ninth recipient. Section-label and push-subscription reads overlap the atomic opening claim, but delivery is allowed only after that claim succeeds. The same dispatch logic is used by the Vercel fallback.

On-demand label lookups within each cycle are shared by devices watching the same semester/index. Those per-cycle requests never cross semesters or survive into the next cycle; the persistent worker's separate public preloading cache is described below. Each device's subscription remains a fresh read, and every delivery still needs its own atomic watch claim.

Concurrent recipient lookups now share fresh, per-cycle batches in both runtimes, with at most 100 device IDs per batch. The existing worker preflight is retained. A shared 16-recipient opening takes one subscription read rather than sixteen even without preflight hints. Failed batches return retryable errors and cannot silently mark recipients delivered. No push endpoint or credential enters a public cache.

New opening work takes delivery slots before confirmed closure updates in the same semester. The global delivery limit remains 32; no queued watch is claimed until it actually starts. A controlled test put 100 confirmed closures before 20 openings in source order and verified all 20 openings took slots first. Another test started alerts for 20 friends together with one fresh recipient batch despite eight stalled push requests. Existing 300-device bounded-load and worker/fallback race tests still pass. These tests use mocked network traffic, not measured phone-delivery capacity.

An expired in-flight subscription is deleted only if its endpoint and credentials still match. A concurrent phone renewal is preserved, and the original opening is released for retry against the renewed registration. This race is covered in both the persistent worker and fallback.

The persistent worker additionally preloads public course labels in the background, starting after any current opening alerts have been dispatched. Only exact semester/index titles are cached, for up to five minutes. Warming uses batches of at most 100 indexes, at most two concurrent reads, one background warm at a time, and a two-second timeout per batch. Watch changes prune inactive entries. Failed or unfinished warming falls back to the existing on-demand lookup; alerts never wait for the background warm to finish. Watches, subscriptions, seat status and delivery claims remain fresh. This read-only metadata warm can span cycles and is drained on shutdown. The polling interval is unchanged by this optimization.

Worker `[alert-timing]` records include `labelCached` to distinguish warm dispatches. A controlled three-run slow-title comparison injected 200 ms for label lookup, 70 ms for claim/subscription reads and 30 ms for the push request. Median dispatch fell from 233 ms without preloading to 118 ms with preloaded labels. Those are simulated server-path timings, not production phone-delivery measurements; the original preparation path is already parallel, so gains depend on whether label lookup was the slowest stage. A read-only live query loaded the exact Organic Chemistry 13913 label in one request; 100 subsequent fresh-cache accesses added no requests.

Atomic claims, generation checks, sustained closure confirmation, retry backoff, and provider Retry-After handling remain in place. Workers wait for started tasks to settle before completing a cycle, including when another task fails. High-priority push was already enabled. Provider acceptance is not a delivery receipt; upstream feed timing, Wi-Fi, Apple/Google push services, and the phone can still affect which app alerts first.

Publishing the web release updates the fallback, but does not update the independent Ubuntu laptop. After merging this release, run on that laptop:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
sudo systemctl restart poll-worker
sudo systemctl status poll-worker --no-pager
```

Confirm its startup log says `base interval 250ms + up to 100ms jitter`. Do not claim that the faster worker is live until the laptop update and running status are verified.
