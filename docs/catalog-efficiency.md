# Shared public catalog reads

The catalog API keeps its existing CDN cache and adds bounded per-instance request sharing. Concurrent requests for the same semester, including query-string variants, share one paginated build. At most four catalog builds are retained or in flight; a fifth distinct simultaneous build fails without starting more database traffic. Settled entries can be evicted. The professor directory is shared across semesters in that instance.

Only public course and RMP metadata is cached. Seats still come from live Rutgers availability checks, and watches and push registrations never enter this cache. Failed refreshes remain uncached and retryable. The combined snapshot expires when its oldest constituent expires. CDN lifetime uses the remaining freshness, so a warm-instance hit cannot give old ratings a new five-minute lifetime.

A controlled API test with twenty simultaneous origin requests and a 1,001-course fixture used three database page reads instead of sixty independent page reads: 95% fewer reads for that simulated burst. A subsequent warm call needed no database reads. The injected 20 ms page latency produced 58 ms for the cold burst and under 1 ms for the warm call in the recorded run. This excludes real network and phone delay. Vercel already caches and collapses many requests, so these figures are not an additional account-wide 95% savings guarantee. Instance restarts and separate server instances each need their own warm-up.

Compact catalog schema version 2 retains `rmp_first_name`. Version 1 dropped it while the client requires it for identity validation, causing valid RMP results to be filtered out after catalog warming. The new schema preserves that check, and old stored snapshots rebuild from the network. Search fixtures now carry real-shaped comma-separated instructor names and profile first names rather than bypassing identity validation.

No database migration, new dependency or paid service is needed. Publication updates the web API and clients; the independent Ubuntu worker still needs a pull and restart for its notification and reconciliation changes.
