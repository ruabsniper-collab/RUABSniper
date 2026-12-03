# Notification performance

The persistent Ubuntu worker targets cycle starts every 0.75–0.85 seconds, including request time. Checks remain sequential; a long cycle waits at least 100 ms before the next one. Failed feeds retain exponential backoff and jitter. This is a detection target, not a guarantee of phone delivery within that interval.

Ubuntu logs after installing the previous one-second worker showed recent cycles of 132–138 ms and an observed maximum of 934 ms. That supports trying a modestly shorter interval, while retaining the sequential overrun behavior. Reducing the target interval from 1–1.1 seconds to 0.75–0.85 seconds reduces average polling wait by approximately 125 ms if openings occur uniformly between checks; claim, send and phone-delivery delays are additional. Actual gains need follow-up logs from the updated laptop.

After the first cycle, known semesters' feeds start alongside the fresh watch-list read instead of waiting for it. No watch rows, subscriptions or seat status are reused between cycles. Newly watched semesters are fetched in the same cycle; removed watches cannot notify from an old list. Prefetched requests settle before the next cycle, even if their semester is no longer watched. Heartbeats include cycle duration, average duration and maximum duration so an overloaded or slow connection is visible.

Each semester's opening alerts proceed as soon as its feed arrives; a slower semester does not hold them up. Up to eight watches per semester are handled concurrently. Section-label and push-subscription reads overlap the atomic opening claim, but delivery is allowed only after that claim succeeds. A slow push recipient therefore does not serialize all recipients behind it. The same dispatch logic is used by the Vercel fallback.

Atomic claims, generation checks, sustained closure confirmation, retry backoff, and provider Retry-After handling remain in place. Workers wait for started tasks to settle before completing a cycle, including when another task fails. High-priority push was already enabled. Provider acceptance is not a delivery receipt; upstream feed timing, Wi-Fi, Apple/Google push services, and the phone can still affect which app alerts first.

Publishing the web release updates the fallback, but does not update the independent Ubuntu laptop. After merging this release, run on that laptop:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
sudo systemctl restart poll-worker
sudo systemctl status poll-worker --no-pager
```

Confirm its startup log says `base interval 750ms + up to 100ms jitter`. Do not claim that the faster worker is live until the laptop update and running status are verified.
