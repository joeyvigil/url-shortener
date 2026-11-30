# Stage 1 spec — scalable URL shortener, running locally

Goal: a working URL shortener built as a modular monolith, running locally in Docker
Compose with multiple web replicas behind a load balancer, a background worker, a
scheduler, Postgres and Valkey — plus a k6 load test to find and fix bottlenecks.

Everything must be free and run on one Linux PC.

## Features
1. **Create a short link** — `POST /api/links` with `{ "url": "https://..." }`
   → `201 { "code": "aB3xY9k", "shortUrl": "http://localhost:8080/aB3xY9k", "url": "..." }`
   - Validate the URL (http/https only, max length 2048).
   - Optional `customCode` (4–32 chars, `[A-Za-z0-9_-]`); `409` if taken.
   - Generated codes: 7 random base62 chars from a crypto RNG. Rely on the DB unique
     constraint; on collision, retry a few times.
   - Rate limited per IP (e.g. 30/min) using Valkey so the limit is shared across replicas.
2. **Redirect** — `GET /:code` → `302` to the target URL, or `404`.
   - Use 302, not 301: browsers cache 301s, so repeat clicks wouldn't be counted.
   - This is the hot path. Use **cache-aside** in Valkey (TTL ~1h) and also cache
     "not found" briefly (~60s) so bad codes don't hammer Postgres.
   - Recording the click must **not** slow the redirect: publish an event and return.
3. **Link info** — `GET /api/links/:code` → code, url, createdAt.
4. **Stats** — `GET /api/links/:code/stats` → total clicks, clicks per day (last 30 days),
   top referrers.
5. **Health** — `GET /healthz` (process alive) and `GET /readyz` (DB + Valkey reachable).

## Modules
### `links`
- Schema `links`: table `links(id bigserial pk, code text unique not null,
  url text not null, created_at timestamptz not null default now())`.
- `api.ts` exports: `createLink`, `resolveCode` (cache-aside), `getLink`, `linkExists`.
- Routes: create, info, redirect.
- On redirect publishes `link.clicked { code, at, referrer, userAgent, ip }`.
  (Store a hashed IP, not the raw IP.)

### `analytics`
- Schema `analytics`:
  - `clicks(id bigserial, code text, at timestamptz, referrer text, ua text, ip_hash text)`
    with an index on `(code, at)`.
  - `daily_stats(code text, day date, clicks bigint, primary key (code, day))`.
- Subscribes to `link.clicked` → adds a job to the BullMQ `clicks` queue (web role).
- Worker: consumes click jobs and **batch inserts** them (e.g. up to 500 rows or
  every 1s, whichever comes first). Explain why batching matters in a comment.
- Scheduler: every minute, rolls new rows from `clicks` up into `daily_stats`
  (idempotent upsert; track a watermark so rows aren't counted twice).
- Stats route reads from `daily_stats` (not by counting raw clicks), and calls
  `links.api.linkExists` to return 404 for unknown codes. It must not query `links.*` tables.

## Platform (`src/platform/`)
- `config.ts` — Zod-validated env (DATABASE_URL, VALKEY_URL, PORT, BASE_URL, ROLE, ...).
- `db.ts` — `pg` Pool (sized via env) + small query helper.
- `migrate.ts` — applies `src/modules/*/db/migrations/*.sql` in order, tracked in a
  `public.schema_migrations` table. Runs as a one-off `migrate` service in Compose.
- `valkey.ts` — shared ioredis connection(s).
- `queue.ts` — BullMQ queue/worker factories.
- `events.ts` — typed in-process event bus (publish/subscribe).
- `http.ts` — Fastify setup, health routes, error handler, request logging.
- `shutdown.ts` — graceful shutdown helper.
- `src/main.ts` — parses `--role` and starts web | worker | scheduler.

## Infrastructure (docker-compose.yml)
- `caddy` — listens on `localhost:8080`, round-robins across web replicas
  (use Docker DNS for discovery, e.g. `dynamic a` upstreams).
- `web` — `deploy.replicas: 3`, `--role=web`.
- `worker` — `--role=worker` (replicas: 1, easy to raise).
- `scheduler` — `--role=scheduler` (exactly 1; explain why in a comment).
- `migrate` — runs migrations, then exits; app services depend on it completing.
- `postgres` (17) with a named volume, healthcheck. `valkey` (8), healthcheck.
- Response header `X-Served-By` (hostname) so you can see load balancing working.
- Multi-stage `Dockerfile` (build with tsc → small runtime image, non-root user).

## Load testing (`loadtest/`)
- k6 scripts, run through the `grafana/k6` Docker image on the compose network.
- `redirect.js`: setup creates ~1,000 links, then ramps up virtual users hitting
  `GET /:code` (mostly popular codes, some random/unknown) for a few minutes.
- `create.js`: a smaller test of link creation (with rate limiting relaxed via env).
- Record results (requests/sec, p95/p99 latency, error rate) in `docs/loadtest-results.md`,
  before and after each optimization, with a sentence on what changed and why.

## Quality gates
- `npm run check` passes (typecheck, Biome, Vitest, dependency-cruiser).
- Unit tests: code generation, URL validation, event bus, batching logic.
- Integration tests for links + analytics against real Postgres/Valkey from Compose
  (Testcontainers is optional; using the Compose services is fine).
- A deliberate cross-module import (e.g. analytics importing `links/internal`) must fail
  `check:boundaries` — verify this once, then remove it.

## Milestones (do them in order; verify each before moving on)
1. Project skeleton: package.json, tsconfig, Biome, Vitest, dependency-cruiser config,
   folder structure, `npm run check` passing on an empty-ish app.
2. Platform: config, db, migrations, valkey, http with health routes; Postgres + Valkey in
   Compose; `npm run dev` serves `/readyz`.
3. `links` module: create + info + redirect (no cache yet) with tests.
4. Full Compose stack: Dockerfile, Caddy, 3 web replicas, migrate service; show
   `X-Served-By` changing across requests.
5. `analytics` module: event → queue → batched worker inserts → scheduler rollup → stats route.
6. First load test — record baseline numbers in `docs/loadtest-results.md`.
7. Add Valkey cache-aside + negative caching for redirects, plus rate limiting.
   Load test again; record and explain the difference.
8. README: what it is, how to run, architecture diagram (ASCII), what each milestone taught.

## Out of scope for stage 1 (later stages)
- Stage 2: deploy to OCI Always Free with Terraform (2 app VMs + 1 DB VM behind the OCI
  load balancer), GitHub Actions CI/CD building arm64 images, backups to Object Storage,
  monitoring, Cloudflare in front.
- Stage 3: OKE (Kubernetes) with autoscaling, zero-downtime deploys.
- No user accounts / auth, no frontend UI in stage 1 (curl + k6 are enough).
