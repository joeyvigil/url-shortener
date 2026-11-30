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
