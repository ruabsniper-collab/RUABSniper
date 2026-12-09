# Earlier opening dispatch

The persistent worker previously waited for the complete watch-list request before starting every claim and subscription lookup, even if the concurrently fetched Rutgers feed already showed a watched section opening.

It now remembers the previous cycle's watch metadata as scheduling hints. When the new feed confirms an opening, it starts a fresh, bounded recipient lookup and submits delivery work immediately. Every send still requires an atomic database claim matching the current watch ID, device and delivery generation. Deleted watches cannot pass that claim; worker/fallback races still produce one send. Hints and the Rutgers feed alone do not authorize delivery.

No subscription keys or seat statuses are cached across cycles. A batch handles at most 32 candidate devices per semester, reduced by occupied delivery slots. Closed feeds and a full delivery pool cause no speculative subscription read. New watches and devices that are absent from the hints use the ordinary fresh lookup. Within a cycle, multiple watches for a device share its subscription lookup. No schema or dependency changes are required.

## Evidence

`backend/tests/pushDelivery.test.ts` intercepts every network call and never sends real notifications.

- Controlled comparison (three samples per path, 120 ms watch read, 200 ms subscription read, 70 ms claim, 30 ms push): baseline median 357 ms; overlapping lookup median 245 ms. This isolates the overlap and is not a production latency claim.
- A separate stalled-watch-query test confirms the persistent early path sends before the broad watch query completes, and the later normal scan cannot duplicate it.
- Removed watches, new devices, revoked subscriptions, full delivery pools and worker/fallback races remain covered.
- A 20-recipient shared opening performs one fresh subscription request instead of 20.
- All 59 notification tests pass, along with both type checks and the production build.

A read-only component benchmark against the live database from the Windows laptop measured five sequential watch/subscription read samples of 378, 331, 241, 272 and 412 ms (median 331); overlapping samples were 338, 313, 199, 353 and 209 ms (median 313). Network variance is substantial. This was not run from Ubuntu, made no claims or sends, and does not measure full alert latency or phone receipt.

Existing alert logs now include `subscriptionPrefetched`, alongside claim/subscription/push timings, so the installed worker's actual alert performance can be assessed. Startup and newly added watches still have the original path until hints are available. No polling frequency increase was made.

After publication: on Ubuntu run `cd ~/RUABSniper/backend`, `git pull --ff-only`, and `sudo systemctl restart poll-worker`.
