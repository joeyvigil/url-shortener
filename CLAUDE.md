# URL Shortener — project instructions

## Purpose
This is a **learning project**. The owner is learning how to build a *scalable* application
for the first time. Optimize for clarity and understanding, not cleverness:
- Prefer simple, readable code over abstractions. No frameworks-within-frameworks.
- When making a non-obvious design choice (caching, queues, indexes, statelessness),
  leave a short comment explaining **why**, and mention it in your summary.
- Work in small, verifiable steps. After each milestone, run it and show it works.
- Cost must stay **$0**: everything runs locally in Docker. Later stages target the
  Oracle Cloud (OCI) Always Free tier (ARM / arm64).

Stage 1 (local, `docs/stage-1-spec.md`) is complete. The current task spec is
`docs/stage-2-spec.md` (deploy to OCI Always Free). Read it before starting work.

## Architecture: modular monolith
One codebase, one Docker image, run in three **roles** chosen by a CLI flag:
- `--role=web` — HTTP API + redirects (stateless, runs as several replicas)
- `--role=worker` — consumes background jobs from the queue
- `--role=scheduler` — periodic jobs (e.g. stats rollups)

Business code lives in modules under `src/modules/<name>/`. Shared infrastructure lives
in `src/platform/`.

### Module rules (enforced by dependency-cruiser in CI — do not weaken the rules)
1. A module's **only** public entry point is `src/modules/<name>/api.ts`
   (plus `events.ts` for event type definitions).
   Other modules may import those files and nothing else from that module.
2. Never import another module's `internal/` or `db/` files.
3. **Each module owns its data**: one Postgres schema per module (`links.*`, `analytics.*`).
   A module never reads or writes another module's tables — it calls that module's `api.ts`.
4. Side effects across modules go through the in-process **event bus**
   (`src/platform/events.ts`), not direct calls, when the caller doesn't need an answer.
5. `src/platform/` must never import from `src/modules/`.

### The web role must be stateless
No in-memory sessions, caches or counters that other replicas would need. Shared state
goes in Postgres or Valkey. (Small per-process caches are fine only if staleness is OK
and it's commented.)

## Stack
- **Node.js 24 LTS** in Docker (`node:24-alpine`); local Node is newer, which is fine.
- **TypeScript** (strict mode, ESM), run in dev with `tsx`, built with `tsc`.
  Pinned to **TS 6**: TS 7.0 (the Go port) lacks the compiler API dependency-cruiser
  needs, so boundary checks silently cruise 0 files. Revisit when TS 7.1 is stable.
  Relative imports use `.ts` extensions; `tsc` rewrites them to `.js` on build.
- **npm** (pnpm is not installed — don't use it).
- **Fastify** for HTTP, **Zod** for validation of all input and env config.
- **PostgreSQL 17** via the `pg` driver with **hand-written SQL** (no ORM — learning SQL is
  part of the point). Migrations are plain `.sql` files per module, applied by a small
  runner in `src/platform/migrate.ts`.
- **Valkey 8** (Redis-compatible) via `ioredis`, as TWO instances: `valkey-cache` (64 MB,
  `allkeys-lru`: redirect cache + rate limits, `CACHE_VALKEY_URL`) and `valkey-queue`
  (`noeviction` + AOF: BullMQ only, `VALKEY_URL`). Never put must-keep data in the cache one.
- **BullMQ** (on Valkey) for the job queue.
- **Pino** logging (Fastify's built-in), structured JSON, every log line includes `module`.
- **Vitest** for tests. **Biome** for lint + format. **dependency-cruiser** for boundaries.
- **Caddy** as the local load balancer in front of the web replicas.
- **k6** for load tests — it is NOT installed locally; run it via the `grafana/k6` Docker image.

## Commands
(Keep this section updated as scripts are added.)
- `cp .env.example .env` once; dev server runs on port 3100 (3000/8080 are taken on this machine)
- `npm run db:up` — start Postgres + valkey-queue in Docker and wait until healthy (dev and
  tests use one Valkey: `CACHE_VALKEY_URL` unset falls back to `VALKEY_URL`; tests use DB 1/2)
- `npm run migrate` — apply pending SQL migrations
- `npm run dev` — run web role locally with tsx watch (needs `npm run db:up`)
- `npm run build` — tsc to `dist/` + copy `.sql` migrations alongside
- `npm run typecheck` / `npm run lint` / `npm run test` / `npm run check:boundaries`
  Tests need `npm run db:up`. They use a separate `shortener_test` DB (auto-created and
  migrated by `test/global-setup.ts`) and Valkey DB 1, so they never touch dev data.
- `npm run check` — all of the above; must pass before a milestone is considered done
- `docker compose up -d --build --wait` — full stack at http://localhost:8090 (Caddy + web x3 +
  worker + scheduler + migrate + Postgres + valkey-queue + valkey-cache). Port: `HTTP_PORT=xxxx`.
  Note: `npm run dev` (port 3100) and the stack share the same Postgres/Valkey containers.
- `docker compose up -d --scale web=5` — change replica count; Caddy picks them up within ~5s
- `docker buildx build --platform linux/arm64 .` — verify the OCI (ARM) build (~3 min via QEMU)
- `npm run loadtest` / `npm run loadtest:create` — k6 (pinned 2.4.0) in Docker against the running
  stack via Caddy. Reset data first (`docker compose down -v && docker compose up -d --wait`)
  and record results in `docs/loadtest-results.md`. This laptop is a 4-thread i5-4300U.
- `npm run stack:loadtest` — start the stack with the create rate limit lifted (k6 is one IP).
  Shell overrides for the stack: `RATE_LIMIT_CREATE_PER_MIN`, `LOG_REQUESTS` (default false).
- CI: `.github/workflows/ci.yml` runs `npm run check` on every push/PR; on `main` it builds
  amd64 + arm64 natively and publishes `ghcr.io/joeyvigil/url-shortener:{main,sha-<commit>}`.
  Lint workflows with `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest`.
- Git: push over HTTPS (SSH is blocked on this network); commits use the GitHub noreply email.

## Decisions that differ from / extend the spec
- `analytics.clicks` has `event_id uuid UNIQUE` + `inserted_at`: idempotent inserts under
  at-least-once delivery, and a safe rollup watermark (rollup lag 30s ≥ 2× the 10s insert
  `statement_timeout` — see `analytics/internal/repo.ts`).
- The IP is HMAC-hashed (`IP_HASH_SECRET`) in the web process; the raw IP never reaches the queue.
- Referrers are stored as host only; `analytics.daily_referrers` backs "top referrers".
- Event types are added to `platform/events.ts`'s `EventMap` by declaration merging from each
  module's `events.ts`, so platform never imports modules.

## Conventions
- Config comes only from env vars, parsed once with Zod in `src/platform/config.ts`.
- All SQL uses parameterized queries. Never string-concatenate user input into SQL.
- Every HTTP input is validated with Zod at the route.
- Graceful shutdown on SIGTERM for every role (stop accepting work, drain, close pools).
- Images must build for `linux/arm64` as well as `linux/amd64` (OCI ARM later).
- Don't add dependencies casually; say why when you add one.
- Commit only when asked. Keep commits small and per milestone.
