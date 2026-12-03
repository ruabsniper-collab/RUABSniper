# Notification performance

The persistent Ubuntu worker targets cycle starts every 0.25–0.35 seconds when work fits, including request time. Checks remain sequential; a long cycle waits at least 100 ms before the next one. Failed feeds retain exponential backoff and jitter. Rutgers Retry-After instructions take priority, including when only one semester fails. This is a detection target, not a guarantee of phone delivery within that interval.

Ubuntu logs after installing the previous one-second worker showed recent cycles of 132–138 ms and an observed maximum of 934 ms. A 250 ms target accommodates those fast cycles; cycles near 270 ms take at least 370 ms including the minimum rest. Relative to the previous 500–600 ms target, average polling wait can fall by roughly 125 ms when checks fit and openings occur uniformly between checks. Actual gains need follow-up laptop logs; this is not a proven universal minimum.

After the first cycle, known semesters' feeds start alongside the fresh watch-list read instead of waiting for it. No watch rows, subscriptions or seat status are reused between cycles. Newly watched semesters are fetched in the same cycle; removed watches cannot notify from an old list. Prefetched requests settle before the next cycle, even if their semester is no longer watched. Heartbeats include cycle duration, average duration and maximum duration so an overloaded or slow connection is visible.

Heartbeats also report watch-list read time and the slowest semester-feed read time. Opening attempts that own the delivery claim emit `[alert-timing]` records with queue, claim, label, subscription and push-request durations. `totalMs` starts after both the fresh watch list and semester feed are available. Lookup stages run concurrently, so their durations should not be added together. An `accepted` outcome means the push provider accepted the request; it does not measure arrival on the phone. No phone-delivery telemetry, subscription keys, endpoint or device ID is added to these records.

Each semester's opening alerts proceed as soon as its feed arrives; a slower semester does not hold them up. Up to sixteen watches per semester are handled concurrently, so eight slow recipients no longer block a ninth recipient. Section-label and push-subscription reads overlap the atomic opening claim, but delivery is allowed only after that claim succeeds. The same dispatch logic is used by the Vercel fallback.

Within each cycle, all devices watching the same semester/index share one course-label lookup instead of repeating it per device. Labels are never shared across semesters or retained into the next cycle. Each device's subscription remains a fresh read, and every delivery still needs its own atomic watch claim.

Atomic claims, generation checks, sustained closure confirmation, retry backoff, and provider Retry-After handling remain in place. Workers wait for started tasks to settle before completing a cycle, including when another task fails. High-priority push was already enabled. Provider acceptance is not a delivery receipt; upstream feed timing, Wi-Fi, Apple/Google push services, and the phone can still affect which app alerts first.

Publishing the web release updates the fallback, but does not update the independent Ubuntu laptop. After merging this release, run on that laptop:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
sudo systemctl restart poll-worker
sudo systemctl status poll-worker --no-pager
```

Confirm its startup log says `base interval 250ms + up to 100ms jitter`. Do not claim that the faster worker is live until the laptop update and running status are verified.
