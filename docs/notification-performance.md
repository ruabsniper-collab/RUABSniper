# Notification performance

## Locked-screen display and idle diagnostics

Send one backwards-compatible declarative message (`web_push: 8030`, `mutable: false`) per alert. On supporting Apple platforms (iOS/iPadOS 18.4 and later), the platform can display the title/body and navigate to the section without launching the site's service worker. Older browsers and previously installed workers still receive the original top-level title, body and URL and display the same single notification. The updated worker additionally understands a declarative-only payload. This removes a dependency on worker startup; it cannot force delivery through a broken Apple/device connection or override the user's notification settings.

Shipping WebKit requires absolute navigation and icon URLs. A live diagnostic using relative URLs was accepted by the provider but did not appear on the phone; WebKit source inspection revealed that incompatibility. The builder now requires an explicitly known, approved subscription origin and otherwise keeps the established legacy payload. Both production senders and the Settings test sender use the app_origin field from the existing recipient lookup. Existing subscriptions register their current origin once when the app next checks notification status; new subscriptions include it in their existing registration write. The confirmed test phone was backfilled individually, without guessing other installations. Full URLs preserve exact index and term; unknown origins, invalid external links and oversized envelopes fall back safely. The additive field is documented in docs/sql/push-origin.sql and applied before rollout. No per-alert query or background keepalive is added; recipient rows are slightly larger by the origin string, and each existing installation makes one small registration update. The user confirmed the corrected test appeared while locked on Rutgers Wi-Fi, without the imperative-handler suffix. This is one successful delivery, not proof that all intermittent delivery stalls are solved or a precise end-to-end latency measurement.

Immutable declarative delivery does not run the worker's `push` handler on supporting platforms. Therefore the absence of a `sw-push` diagnostic callback is expected for that path and cannot establish failure. Explicit user confirmation checks locked-screen appearance; tapping a labeled test can still produce app-start/section-route diagnostics. A test title ending in `updated` identifies the older imperative handler; a direct-display test retains its original title. Receipt callbacks from the legacy path include the return network trip and logging time, and are not precise banner timestamps.

Controlled tests cover the legacy envelope, declarative-only parsing, one displayed notification, exact section navigation, both installation origins, invalid links, oversized-payload fallback, and actual encrypted SDK sends over localhost TLS. The candidate cold connection logs break setup into DNS, TCP and TLS phases using existing socket events, without extra lookup requests. Cold sends still require network setup; no phone speedup is inferred from local tests.

Primary implementation references: [Shipping WebKit URL parser](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/Modules/notifications/NotificationJSONParser.cpp), [WebKit's introduction](https://webkit.org/blog/16535/meet-declarative-web-push/), [Apple's WWDC explanation](https://developer.apple.com/videos/play/wwdc2025/235/), [Push message parsing](https://www.w3.org/TR/push-api/#declarative-push-message-parser), and [notification URL resolution](https://notifications.spec.whatwg.org/#create-a-notification).

Push sends now use a dedicated HTTPS pool, retaining idle sockets for up to 30 seconds (or the provider's shorter limit) instead of Node's default five-second idle retention. Both paths already had keep-alive enabled. The change can avoid TCP/TLS setup for subsequent alerts that arrive while the provider connection is still reusable; it does not preconnect, ping, send probes, or change any Supabase operation. It cannot improve a cold connection or guarantee faster delivery to a phone. Idle retention is bounded at 32 sockets per origin, matching the persistent delivery limit; active requests get no additional agent queue. Idle sockets are unreferenced by Node and drained/destroyed when the Ubuntu worker stops.

Push request timeout remains 10 seconds, urgency remains high, TLS certificate and hostname validation remain enabled, and delivery backoff/expired-subscription handling remain in the original callers. There are no automatic transport retries that could duplicate a notification. Accepted-send logs include only `reused`, optional `setupMs`, and `tlsResumed` connection diagnostics; these require no new telemetry request or database write. `setupMs` measures socket creation through TLS establishment, not phone delivery.

Local HTTPS tests use real encrypted Web Push SDK requests and a localhost-only test certificate. After 5.3 seconds idle, the default pool reconnects while the dedicated pool reuses its existing socket: two connections versus one for the same two sends per pool. Tests also cover two 32-recipient parallel bursts, fresh payload encryption, idle-server closure, request timeouts, connection resets, and rejecting untrusted/mismatched certificates. These demonstrate avoided connection setup and preserved local behavior, not measured production milliseconds or phone latency. Real-world provider idle limits and network changes determine how often reuse helps.

The persistent Ubuntu worker targets request starts every 0.25–0.35 seconds per semester when work fits, including request time. Each semester has at most one request in flight; a long request waits at least 100 ms before the next one. Failed feeds retain exponential backoff and jitter independently. Rutgers Retry-After instructions still pause all new semester requests, including when only one semester is rate limited. This is a detection target, not a guarantee of phone delivery within that interval.

Semester feeds now run on independent deadlines, with at most four requests/dispatches in flight overall. A 10-second stalled semester no longer blocks subsequent healthy-semester checks. Adding, removing or re-adding a semester cannot overlap its outstanding request; removed responses are discarded. Removing a semester or stopping the worker aborts its request, and shutdown drains started work. The one-shot/serverless fallback keeps its existing implementation.

Watch synchronization remains a single shared sequential loop at its existing 250–350 ms target, rather than one database revision query per semester. Semester callbacks use the shared watch snapshot and the freshly returned seat feed; they do not download watches or query revisions. Every alert and closure still requires the exact atomic database claim, and successful claims patch the shared snapshot immediately. Realtime invalidation, revision verification, reconciliation, and fresh-read fallback remain in place. If all active semesters fail, shared watch synchronization retains outage backoff. Compared with the previous blocked loop, healthy checks can continue during a partial outage; this restores their normal traffic budget rather than increasing normal polling frequency. Actual total egress still depends on changes, retries, and network conditions.

Deterministic tests simulate a 10-second stalled semester while a healthy 100 ms feed completes 40 checks at 250 ms starts. Tests also cover unchanged 350 ms jittered starts, the 100 ms rest after a 270 ms request, isolated failures, global Retry-After, bounded concurrency, removal/re-addition, and shutdown. A mocked delivery integration catches a second healthy opening while another semester is still stalled with zero watch-list downloads from the feed callbacks. These are controlled tests, not live phone-latency measurements.

Ubuntu logs after installing the previous one-second worker showed recent cycles of 132–138 ms and an observed maximum of 934 ms. A 250 ms target accommodates those fast cycles; cycles near 270 ms take at least 370 ms including the minimum rest. Relative to the previous 500–600 ms target, average polling wait can fall by roughly 125 ms when checks fit and openings occur uniformly between checks. Actual gains need follow-up laptop logs; this is not a proven universal minimum.

Known semesters' feed schedules run independently of the shared watch-source read. The persistent worker's in-memory watches use Realtime plus a compact database revision check every watch cycle; see `watch-egress.md` for authoritative refresh and failure behavior. Subscriptions and live seat feeds are not cached across requests. Newly watched semesters start after their authoritative watch refresh; removed watches cannot notify from an old list because every send still requires a matching atomic database claim. Heartbeats distinguish watch-cycle duration from feed latency, and report bounded feed concurrency and failures.

Heartbeats also report watch-list read time and the slowest semester-feed read time. Opening attempts that own the delivery claim emit `[alert-timing]` records with queue, claim, label, subscription and push-request durations. `totalMs` starts after both the fresh watch list and semester feed are available. Lookup stages run concurrently, so their durations should not be added together. An `accepted` outcome means the push provider accepted the request; it does not measure arrival on the phone. No phone-delivery telemetry, subscription keys, endpoint or device ID is added to these records.

Each semester's opening alerts proceed as soon as its feed arrives; a slower semester does not hold them up. Up to sixteen watches per semester are handled concurrently, so eight slow recipients no longer block a ninth recipient. Section-label and push-subscription reads overlap the atomic opening claim, but delivery is allowed only after that claim succeeds. The same dispatch logic is used by the Vercel fallback.

On-demand label lookups within each cycle are shared by devices watching the same semester/index. Those per-cycle requests never cross semesters or survive into the next cycle; the persistent worker's separate public preloading cache is described below. Each device's subscription remains a fresh read, and every delivery still needs its own atomic watch claim.

Concurrent recipient lookups now share fresh, per-cycle batches in both runtimes, with at most 100 device IDs per batch. The existing worker preflight is retained. A shared 16-recipient opening takes one subscription read rather than sixteen even without preflight hints. Failed batches return retryable errors and cannot silently mark recipients delivered. No push endpoint or credential enters a public cache.

New opening work takes delivery slots before confirmed closure updates in the same semester. The global delivery limit remains 32; no queued watch is claimed until it actually starts. A controlled test put 100 confirmed closures before 20 openings in source order and verified all 20 openings took slots first. Another test started alerts for 20 friends together with one fresh recipient batch despite eight stalled push requests. Existing 300-device bounded-load and worker/fallback race tests still pass. These tests use mocked network traffic, not measured phone-delivery capacity.

An expired in-flight subscription is deleted only if its endpoint and credentials still match. A concurrent phone renewal is preserved, and the original opening is released for retry against the renewed registration. This race is covered in both the persistent worker and fallback.

The persistent worker additionally preloads public course labels in the background, starting after any current opening alerts have been dispatched. Only exact semester/index titles are cached, for up to five minutes. Warming uses batches of at most 100 indexes, at most two concurrent reads, one background warm at a time, and a two-second timeout per batch. Watch changes prune inactive entries. Failed or unfinished warming falls back to the existing on-demand lookup; alerts never wait for the background warm to finish. Watches, subscriptions, seat status and delivery claims remain fresh. This read-only metadata warm can span cycles and is drained on shutdown. The polling interval is unchanged by this optimization.

Worker `[alert-timing]` records include `labelCached` to distinguish warm dispatches. A controlled three-run slow-title comparison injected 200 ms for label lookup, 70 ms for claim/subscription reads and 30 ms for the push request. Median dispatch fell from 233 ms without preloading to 118 ms with preloaded labels. Those are simulated server-path timings, not production phone-delivery measurements; the original preparation path is already parallel, so gains depend on whether label lookup was the slowest stage. A read-only live query loaded the exact Organic Chemistry 13913 label in one request; 100 subsequent fresh-cache accesses added no requests.

Atomic claims, generation checks, sustained closure confirmation, retry backoff, and provider Retry-After handling remain in place. One-shot callers drain their started tasks before returning; the persistent worker drains independent feeds and deliveries on shutdown. High-priority push was already enabled. Provider acceptance is not a delivery receipt; upstream feed timing, Wi-Fi, Apple/Google push services, and the phone can still affect which app alerts first.

Publishing the web release updates the fallback, but does not update the independent Ubuntu laptop. After merging this release, run on that laptop:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
sudo systemctl restart poll-worker
sudo systemctl status poll-worker --no-pager
```

Confirm its startup log says `base interval 250ms + up to 100ms jitter` and `independent semester feeds enabled (maximum 4 in flight)`. Do not claim that the isolated worker is live until the laptop update and running status are verified.

## Ubuntu rollout

After the web deployment is ready, update the existing checkout and restart the worker:

```bash
cd ~/RUABSniper/backend
git pull --ff-only
npm ci
sudo systemctl restart poll-worker
sudo systemctl status poll-worker --no-pager
```

The service should show active (running). Existing enabled devices need only reopen the updated app once to register their origin; no permission reset or resubscription is required. The test phone already has its origin recorded.
