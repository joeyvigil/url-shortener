# Load test results

How to run: `docker compose up -d --build --wait`, then `npm run loadtest` (redirects) or
`npm run loadtest:create` (link creation). Before each recorded run, reset data with
`docker compose down -v && docker compose up -d --wait`, so every run starts from the same state.

## Test environment
- **Hardware:** laptop, Intel i5-4300U (2 cores / 4 threads, 2014), 11 GB RAM.
- **Everything shares those 4 threads:** k6 (the load generator), Caddy, 3 web replicas,
  worker, scheduler, Postgres and Valkey. Absolute numbers are therefore limited by
  the hardware; **compare runs with each other, not with other machines**.
- k6 `grafana/k6:2.4.0`, running inside the Compose network and hitting Caddy (`http://caddy`).

### Scenarios
- **redirect.js:** setup creates 1,000 links. Then the number of virtual users (VUs) ramps
  0 → 25 (held for 40s) → 50 (held for 60s) → 0, 2.5 minutes in total. Each VU sends requests
  back-to-back with no pause. Traffic mix: 80% go to 20 "hot" links, 15% to random links
  from the other 1,000, and 5% to unknown codes (which should 404).
- **create.js:** 10 VUs creating links back-to-back for 45s.

---

## Run 1: baseline (milestone 6)
No caching: every redirect is a Postgres lookup and a queue write. Fastify logs every
request at `info` level.

### Redirects (`redirect.js`)
| Metric | Value |
|---|---|
| Throughput | **1,053 req/s** (160,139 requests) |
| Latency avg / median | 31.5 ms / 26.1 ms |
| Latency p95 / p99 | **72.7 ms / 107.8 ms** |
| Max | 686 ms |
| Error rate | 0.00% (all 302/404 answers correct) |

**CPU snapshot at peak (50 VUs)**, where 100% = one full core:

| Container | CPU |
|---|---|
| postgres | 49% |
| k6 (load generator) | 46% |
| valkey | 45% |
| caddy | 43% |
| web ×3 | 32% + 32% + 34% = 98% |
| worker | 14% |
| **total** | **≈ 295% of 400%** |

**Click pipeline:**
- The queue **grew during the test**: 21k jobs waiting at peak and 24k at the end. Web
  produced about 1,000 clicks/s, but the worker managed only about 850/s while competing
  for CPU. The backlog then drained within seconds once the load stopped.
- Valkey memory with a 24k backlog: about 2.4 MB, nowhere near the 256 MB limit.
- **No clicks lost:** web logged 151,050 redirects (302), and Postgres stored 151,050 clicks
  with 151,050 distinct event IDs.

### Link creation (`create.js`)
| Metric | Value |
|---|---|
| Throughput | **799 req/s** (35,963 links) |
| Latency avg / p95 / p99 | 11.9 ms / 19.6 ms / 27.8 ms |
| Error rate | 0.00% |

### What the baseline tells us
- **The machine is CPU-saturated.** The latency is mostly *waiting for a CPU*, not slow
  work. Little's Law (a rule that holds for any system with a steady flow of requests)
  says: requests in flight = throughput × latency, so 50 VUs ÷ 1,053 req/s ≈ 47 ms per
  request. With only 10 VUs, link creation shows 12 ms, even though creating a link does
  more work than a redirect.
- **The work per redirect is the thing to cut.** Each redirect currently costs:
  1. a Postgres query. Postgres is the busiest container, even though 80% of traffic hits
     the same 20 links. That's an obvious fit for a cache.
  2. a BullMQ job (several Valkey commands), which is why Valkey sits at 45%.
  3. two JSON log lines (`incoming request` + `request completed`), about 320k lines in total,
     each written by the replica and then by Docker's log driver.
  4. the trip through Caddy (43%).
- These costs follow the code to any hardware, including OCI, so reducing them raises
  the ceiling everywhere.

### Hypotheses for milestone 7
1. **Valkey cache-aside for redirects** (+ negative caching of unknown codes) should take
   most of the load off Postgres.
2. **Logging less per request** should cut CPU on the web replicas. Turning off the
   per-request logs and keeping errors is one option; counting requests as metrics
   instead of log lines is another.
3. Watch whether the click queue still builds up once the redirects are cheaper.

---

## Run 2: Valkey cache-aside for redirects (milestone 7)
**Change:** `resolveCode` checks Valkey first (`links:url:<code>`, 1h TTL ± 10% jitter).
On a miss it queries Postgres and stores the answer. "Not found" is cached for 60s,
and creating a link writes its cache entry immediately. Everything else is the same as
run 1, including per-request logging.

| Metric | Run 1 (baseline) | Run 2 (cache) | Change |
|---|---|---|---|
| Throughput | 1,053 req/s | **1,283 req/s** | **+22%** |
| Latency median | 26.1 ms | 23.1 ms | −12% |
| Latency p95 | 72.7 ms | **55.2 ms** | **−24%** |
| Latency p99 | 107.8 ms | **77.9 ms** | **−28%** |
| Max | 686 ms | 235 ms | |
| Postgres lookups on `links.links` | ≈160,000 (one per request) | **10,711** | **−93%** |
| Postgres CPU at peak | 49% | **21%** | |
| Click queue at end of test | 24,482 (falling behind) | **0** (keeping up) | |
| Clicks stored vs 302s served | 151,050 / 151,050 | 185,026 / 185,026 | no loss |

**Why it worked:** 80% of traffic goes to 20 hot links. After the first request for each,
they never touch Postgres again. A Valkey GET is a simple in-memory hash lookup, while a
Postgres query has to be parsed and planned, go through an index lookup, and run inside a
transaction. That freed CPU, which went into serving more requests and let the worker keep
up with the click queue.

**What the cache can't fix:** the remaining ~10.7k lookups are the 5% of requests for
*random* unknown codes. Each one is new, so it's always a miss. Negative caching only helps
when the *same* bad code is requested repeatedly (a broken link posted somewhere, or a bot
retrying). Per-IP rate limiting on 404s would be the defense against random-code scanning.

**New bottleneck:** at peak, Caddy (57%), Valkey (56%) and k6 (55%) are now the busiest
containers. On a 4-thread machine that also runs the load generator, we're measuring the
laptop's total CPU, not any single component's limit.

## Run 3: per-request logging off (milestone 7)
**Change:** `LOG_REQUESTS=false`. Fastify no longer writes two JSON lines per request;
5xx responses and requests slower than 500 ms are still logged. Cache stays on. I ran it
twice because the first result looked inconsistent.

| Metric | Run 2 (cache) | Run 3a | Run 3b (repeat) |
|---|---|---|---|
| Throughput | 1,283 req/s | 1,365 req/s | 1,503 req/s |
| Latency median | 23.1 ms | 19.5 ms | 18.9 ms |
| Latency p95 | 55.2 ms | 60.8 ms | 49.6 ms |
| Latency p99 | 77.9 ms | 104.6 ms | 81.6 ms |
| Max | 235 ms | 710 ms | 336 ms |
| Web log lines | ≈390,000 | 11 | 11 |

**Conclusion:** dropping per-request logs gives **about 6–17% more throughput** and a lower
median. The p95/p99 differences are within run-to-run noise: the two identical runs
(3a and 3b) differ by 10% in throughput and 23 ms at p99. **Lesson: repeat a run before
believing a small difference,** especially on a laptop that runs other things too.

**Decision:** `LOG_REQUESTS` defaults to `false` in the Compose stack (production-like) and
stays `true` for `npm run dev`. In production, request counts and latencies belong in
*metrics* (counters and histograms, planned for stage 2 monitoring), not in one log line
per request.

## Link creation with rate limiting (milestone 7)
Rate limiting was lifted for the test (`npm run stack:loadtest`); logging on, as in run 1.

| Metric | Run 1 | With rate limiting + cache warm-up |
|---|---|---|
| Throughput | 799 req/s | 627 req/s (−21%) |
| Latency p95 / p99 | 19.6 / 27.8 ms | 24.9 / 34.4 ms |

Each create now makes two extra Valkey round trips: the rate-limit `INCR`+`EXPIRE` and the
cache `SET`. The `SET` is needed anyway, because it replaces a cached "not found" for that
code. That's a good trade for a URL shortener, which sees far more redirects than creates.

With the real limit (30/min), checked through Caddy: requests 1–30 → 201, 31+ → **429** with
`Retry-After`. Putting a fake IP in `X-Forwarded-For` doesn't get around it.

---

## Run 4: split Valkey: cache vs queue (stage 2, milestone 4)
**Change:** the single Valkey became two: `valkey-cache` (64 MB, `allkeys-lru`, no
persistence) for the redirect cache and rate limits, and `valkey-queue` (`noeviction`,
AOF) for BullMQ. The motivation was *reliability* (see `docs/stage-2-spec.md`), but it
also changed performance. Cache on, logging off, fresh data, same as run 3.

| Metric | Run 3a / 3b (one Valkey) | **Run 4a / 4b (split)** |
|---|---|---|
| Throughput | 1,365 / 1,503 req/s | **1,777 / 1,945 req/s** (≈ +30%) |
| Latency median | 19.5 / 18.9 ms | 15.2 / 13.7 ms |
| Latency p95 | 60.8 / 49.6 ms | **44.4 / 41.4 ms** |
| Latency p99 | 104.6 / 81.6 ms | **67.9 / 63.6 ms** |
| Valkey CPU at peak | 61% (one process) | cache 7% + queue 57% |
| Click queue at end | 0 | **69,521 / 85,366** (falling behind) |

**Why it got faster:** Valkey runs commands on **one thread**. Before, every cache GET
waited in line behind BullMQ's job commands on the same thread. Now cache lookups get
their own process (and thread) that's almost idle. Separating workloads with different
needs often helps performance as well as isolation.

**New bottleneck: the click worker.** Web now produces about 1,900 clicks/s and the
worker falls behind (the backlog drained after the test; 279,322 clicks stored). The
worker uses only 18% CPU, so the limit is BullMQ's per-job round trips to `valkey-queue`
(57%), not computation. Options for later: more worker replicas, or fewer Valkey round
trips per click (e.g. the web role buffering clicks and calling `addBulk`). With logs off
there's no 302 count to compare against, so "no loss" here is approximate: ≈95% of
requests were valid codes, which matches the stored count.

### Isolation test: flooding the cache
1,000,000 entries (~180 MB) were written into the 64 MB `valkey-cache` while real
traffic ran:
- Cache memory held at **64.00 MB**: 638,692 least-recently-used keys evicted.
- 200/200 redirects returned 302 during the flood, and **200/200 clicks were stored**.
  `valkey-queue` evicted nothing.
- **The same flood against the old setup** (one Valkey, 64 MB, `noeviction`): 636,014 writes
  refused, then queueing a click job failed with
  `OOM command not allowed when used memory > 'maxmemory'`, so that click would be lost.
