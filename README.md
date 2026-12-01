# URL Shortener

[![CI](https://github.com/joeyvigil/url-shortener/actions/workflows/ci.yml/badge.svg)](https://github.com/joeyvigil/url-shortener/actions/workflows/ci.yml)

A URL shortener built as a learning project in **how to make an application scalable**.
It's a *modular monolith*: one codebase and one Docker image, run in three roles
(web, worker and scheduler). It runs as a full multi-replica stack on one laptop for
$0, and is designed to move to the Oracle Cloud Always Free tier (ARM) next.

```bash
curl -X POST localhost:8090/api/links -H 'content-type: application/json' \
     -d '{"url":"https://github.com"}'
# → {"code":"aB3xY9k","shortUrl":"http://localhost:8090/aB3xY9k","url":"https://github.com"}

curl -i localhost:8090/aB3xY9k          # → 302 Found, Location: https://github.com
curl localhost:8090/api/links/aB3xY9k/stats
```

---

## Architecture

```
                         ┌──────────────────────┐
   client ──HTTP :8090──►│ Caddy (load balancer) │  round-robin; finds replicas via Docker DNS;
                         └──────────┬───────────┘  retries on another replica if one dies
                 ┌──────────────────┼──────────────────┐
                 ▼                  ▼                  ▼
          ┌────────────┐     ┌────────────┐     ┌────────────┐
          │ web (r1)   │     │ web (r2)   │     │ web (r3)   │   --role=web, stateless:
          │ links +    │     │            │     │            │   any replica can serve
          │ analytics  │     │            │     │            │   any request
          └──┬───┬─────┘     └────────────┘     └────────────┘
   redirect: │   │ link.clicked event → BullMQ job
   1. cache  │   │
   2. else DB│   ▼
             │ ┌──────────────────────────────┐  valkey-cache (64 MB, evicts LRU when full):
             ├►│ Valkey ×2                    │  - redirect cache (code → URL, 1h TTL)
             │ │  cache │ queue               │  - "not found" cache (60s), rate limits
             │ │                              │  valkey-queue (never evicts, saved to disk):
             │ └──────────────┬───────────────┘  - "clicks" job queue (BullMQ)
             │                │ jobs
             │                ▼
             │        ┌────────────────┐
             │        │ worker         │  --role=worker: batches up to 500 clicks
             │        │                │  or 1s → ONE insert
             │        └───────┬────────┘
             ▼                ▼
          ┌─────────────────────────────────┐        ┌────────────────┐
          │ PostgreSQL                      │◄───────│ scheduler (×1) │ --role=scheduler:
          │  links.links                    │ rollup │                │ every minute, rolls
          │  analytics.clicks (raw)         │        └────────────────┘ clicks into daily
          │  analytics.daily_stats          │                           aggregates
          │  analytics.daily_referrers      │
          └─────────────────────────────────┘
          migrate (one-off): applies SQL migrations, then exits; app containers wait for it
```

### Life of a click
1. `GET /aB3xY9k` arrives at any web replica through Caddy.
2. The replica looks up the code in the **cache Valkey**. On a miss it queries **Postgres** and caches
   the answer. Unknown codes are cached too, for 60s.
3. It responds **302** right away. Clicks are counted by an event published without
   waiting (fire-and-forget), so recording them never slows the redirect.
4. The analytics module's subscriber puts a job on the **BullMQ** queue in the **queue Valkey**. The
   job contains an HMAC of the client IP; the raw IP never leaves the web process.
5. The **worker** collects jobs and writes them with **one INSERT per batch** (up to 500
   rows). Each click has a unique `event_id`, so if the queue delivers a job twice,
   the second insert does nothing.
6. Once a minute the **scheduler** adds new clicks into `daily_stats` /
   `daily_referrers`. `GET /api/links/:code/stats` reads only those small tables.

### Modular monolith
```
src/
  main.ts                  parses --role and starts web | worker | scheduler
  platform/                shared infrastructure; never imports modules
    config.ts  db.ts  valkey.ts  queue.ts  events.ts  batcher.ts
    http.ts  rate-limit.ts  migrate.ts  shutdown.ts  logger.ts
  modules/
    links/                 owns the `links` Postgres schema
      api.ts               ← the ONLY entry point other code may import
      events.ts            ← event types other modules may subscribe to
      internal/  db/       private
    analytics/             owns the `analytics` schema
      api.ts  internal/  db/
```
The rules (a module is used only through its `api.ts`, each module owns its own tables,
`platform/` never imports a module) are **enforced** by dependency-cruiser in
`npm run check`. For example, `analytics` never reads `links.*` tables; it calls
`linkExists()` from `links/api.ts` instead.

---

## Running it

**Prerequisites:** Docker with Compose, and Node.js 24+ (only needed for development and
tests). Everything else runs in containers.

### Full stack (what you'd deploy)
```bash
docker compose up -d --build --wait    # Caddy + 3×web + worker + scheduler + Postgres + 2×Valkey
curl localhost:8090/healthz            # {"status":"ok"}
docker compose up -d --scale web=5     # more replicas; Caddy finds them within ~5s
docker compose down                    # stop (data is kept; add -v to wipe it)
```
The port defaults to **8090**; change it with `HTTP_PORT=9000 docker compose up -d`.

### Local development
```bash
cp .env.example .env
npm install
npm run db:up        # just Postgres + one Valkey in Docker (serves as both cache and queue in dev)
npm run migrate
npm run dev          # web role with hot reload on http://localhost:3100
```

### Checks and tests
```bash
npm run check        # typecheck + Biome lint + Vitest + dependency-cruiser boundaries
```
Tests need `npm run db:up`. They use a separate `shortener_test` database and Valkey DBs 1 (queue) and 2 (cache)
(both created automatically), so they never touch your dev data.

### Load tests
```bash
npm run stack:loadtest   # stack with the create rate limit lifted (k6 is a single IP)
npm run loadtest         # redirects: 1,000 links, ramp to 50 VUs, 2.5 min
npm run loadtest:create  # link creation: 10 VUs, 45s
```
k6 runs in Docker on the Compose network and goes through Caddy. Results and analysis are
in [`docs/loadtest-results.md`](docs/loadtest-results.md).

---

## API

| Method & path | Description | Responses |
|---|---|---|
| `POST /api/links` | Body `{ "url": "https://…", "customCode"?: "my-link" }` | `201`; `400` invalid; `409` code taken; `429` rate limited (30/min per IP) |
| `GET /:code` | Redirect | `302` to the URL; `404` |
| `GET /api/links/:code` | Link info `{ code, url, createdAt }` | `200`; `404` |
| `GET /api/links/:code/stats` | `{ totalClicks, clicksPerDay[30], topReferrers[10] }`, up to ~90s behind | `200`; `404` |
| `GET /healthz` | Liveness: is the process up? | `200` |
| `GET /readyz` | Readiness: can it reach Postgres and both Valkeys? | `200`; `503` |

- URLs must be `http`/`https` and at most 2,048 characters.
- Custom codes are 4–32 characters of `[A-Za-z0-9_-]`.
- Generated codes are 7 random base62 characters (about 3.5 trillion possibilities).
- Every response has an `X-Served-By` header naming the replica that answered.

## Configuration
All configuration comes from environment variables, validated at startup in
`src/platform/config.ts`. A bad value crashes the process immediately with a clear
message.

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | *(required)* | Postgres connection |
| `VALKEY_URL` | *(required)* | Queue Valkey (`noeviction`; BullMQ) |
| `CACHE_VALKEY_URL` | `VALKEY_URL` | Cache Valkey (LRU-capped; redirect cache + rate limits) |
| `BASE_URL` | *(required)* | Public origin used to build `shortUrl` |
| `IP_HASH_SECRET` | *(required, ≥16 chars)* | HMAC key for hashing client IPs |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Where the web role listens |
| `DB_POOL_MAX` | `10` | Postgres connections per process; replicas × this must stay < 100 |
| `RATE_LIMIT_CREATE_PER_MIN` | `30` | Link creations per IP per minute |
| `LOG_REQUESTS` | `true` (`false` in Compose) | One log line per request |
| `ROLLUP_INTERVAL_MS` | `60000` | How often the scheduler rolls up stats |
| `LOG_LEVEL` | `info` | Pino log level |

---

## Results
Measured on a 2014 laptop (i5-4300U, 4 threads) that also runs the load generator and
every container, so **compare these numbers with each other, not with other machines**.

| Redirect load test | Throughput | p95 | Postgres lookups |
|---|---|---|---|
| Baseline (no cache) | 1,053 req/s | 72.7 ms | ~160,000 |
| + Valkey cache-aside | 1,283 req/s | 55.2 ms | 10,711 (−93%) |
| + Per-request logging off | 1,365–1,503 req/s | 49.6–60.8 ms | ~11,000 |
| + Split cache/queue Valkey | 1,777–1,945 req/s | 41.4–44.4 ms | ~15,000 |

All runs had zero errors, and every click was stored exactly once. Full details:
[`docs/loadtest-results.md`](docs/loadtest-results.md).

---

## What each milestone taught

**1. Skeleton.** Tooling has to be *verified*, not just installed. TypeScript 7.0 broke
dependency-cruiser silently: the boundary check passed while checking 0 files. A check
you've never seen fail is a check you can't trust, so I added a deliberate
cross-module import to make sure it fails. That's also why the project pins TS 6.

**2. Platform.**
- **Liveness vs. readiness.** `/healthz` must not check the database: restarting a
  healthy process won't fix a database outage. `/readyz` does check it, so the load
  balancer stops sending traffic while it fails.
- **Graceful shutdown.** Close things in reverse order of opening: stop HTTP, drain
  in-flight requests, then close the pools.
- **Fail fast on bad config.** A missing env var should crash at startup, not on the
  first request an hour later.
- **Migrations take a Postgres lock**, so two deploys can't run them at the same time.

**3. Links module.**
- **Let the database enforce uniqueness.** "Check if the code is free, then insert" is a
  race between replicas; `INSERT … ON CONFLICT DO NOTHING` is atomic.
- **Use the crypto random generator** for codes, so links can't be guessed or enumerated.
- **Allow only `http`/`https` URLs.** Without this, `javascript:` links become an attack.
- **`EXPLAIN` confirms** the redirect lookup is an index scan.

**4. Compose stack.**
- **Statelessness is what makes replicas interchangeable**: a link created on one replica
  redirects from all of them.
- **Replicas are found through Docker DNS**, so scaling needs no config change.
- **Retries at the load balancer** meant 300/300 requests succeeded while a replica was
  stopped.
- **A multi-stage, non-root, arm64-capable image.** Run `node` directly (not `npm start`)
  so SIGTERM reaches the app.
- **Migrations run as a one-off job**, not on every replica's startup.

**5. Analytics.**
- **Queues decouple fast paths from slow work.** Redirects kept working with the worker
  down, and the queued clicks were written when it came back.
- **Batching** turns hundreds of database round trips into one.
- **At-least-once delivery means handling duplicates**, here with a unique `event_id`.
- **Sequence ids are handed out in order but commit out of order.** A naive "process
  everything above the last id I saw" rollup can skip rows forever. The fix: only
  process rows older than a safe lag.
- **Exactly one scheduler**, because every copy would repeat every periodic job.
- **Hash IPs with HMAC, not plain sha256.** The IPv4 space is small enough to reverse
  plain hashes by brute force.

**6. Baseline load test.**
- **Measure before optimizing.** The machine was CPU-saturated, so latency was mostly
  *waiting for a CPU*.
- **Little's Law** (requests in flight = throughput × latency) explained the numbers.
- **Verify correctness under load:** 151,050 redirects led to exactly 151,050 stored
  clicks.

**7. Cache + rate limiting.**
- **Cache-aside cut Postgres lookups by 93%**, and the CPU it freed let the click worker
  keep up too.
- **Caching "not found" can't stop scanning for random codes.**
- **Repeat a run before believing a small difference.** Two identical runs differed by 10%.
- **Shared state belongs in Valkey.** An in-memory rate limiter gives each client
  limit × replicas.
- **Keys must expire.** With `noeviction`, Valkey never deletes keys on its own, so every
  cache and counter key has a TTL. (This led to splitting Valkey in Stage 2; see below.)
- **Fail open when Valkey is down.**
- **Never trust the client-written part of `X-Forwarded-For`.**

**8. This README.** Writing it down is how you find out whether you understood it.

### Stage 2 so far
**CI.** Every push runs the full check against real Postgres and Valkey. `main` builds
the image natively on amd64 *and* arm64 runners (54s instead of ~3 min under emulation)
and publishes one multi-arch image. A broken test or an illegal import never ships.

**Split Valkey.** The cache and the queue need **opposite rules when memory runs out**:
the cache should delete old entries, and the queue must never delete anything. One
Valkey can only follow one rule, so each got its own instance. We proved it by flooding
the 64 MB cache with 1M entries: it evicted old keys and every click was still recorded.
The same flood against the old single Valkey made it refuse the click (`OOM`). As a bonus,
throughput rose ~30%: Valkey is single-threaded, so cache lookups no longer wait in line
behind queue commands. **Lesson:** don't let disposable data and must-not-lose data share
a failure mode.

---

## What's next
- **Stage 2 (in progress):** deploy to the OCI Always Free tier. The free ARM allowance
  was halved in 2026 (2 OCPUs / 12 GB), so the plan is two 1-OCPU ARM app VMs behind the
  OCI load balancer, plus a small x86 VM for Postgres and both Valkeys. Everything is
  built with Terraform, deployed by GitHub Actions with rolling updates, and backed up
  nightly to Object Storage (with a real restore drill), because Oracle can reclaim idle
  VMs. Cloudflare is deferred until there's a domain. ✅ CI, ✅ split Valkey; next: OCI
  account, Terraform. Full plan: [`docs/stage-2-spec.md`](docs/stage-2-spec.md).
- **Stage 3:** Kubernetes (OKE) with autoscaling and zero-downtime deploys.

Specs: [`docs/stage-1-spec.md`](docs/stage-1-spec.md), [`docs/stage-2-spec.md`](docs/stage-2-spec.md). Project conventions: [`CLAUDE.md`](CLAUDE.md).
