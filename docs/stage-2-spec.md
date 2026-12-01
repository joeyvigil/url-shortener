# Stage 2 spec: deploy to OCI Always Free

Goal: run the Stage 1 app on Oracle Cloud's Always Free tier, built entirely from code
(Terraform plus cloud-init) and deployed automatically by GitHub Actions. Cost must stay
**$0**.

## Constraints (checked against Oracle's Always Free page, 2026-12-01)
Source: https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm

| Resource | Always Free limit | Consequence for us |
|---|---|---|
| Ampere A1 (arm64) | **2 OCPUs + 12 GB total, max 2 VMs** (1,500 OCPU-h / 9,000 GB-h per month) | Halved in 2026 from 4/24. Two 1-OCPU / 6 GB app VMs use all of it. |
| AMD E2.1.Micro (x86) | 2 VMs, ⅛ OCPU (burstable), 1 GB RAM each | Small but free. Our image is multi-arch, so it runs here too. |
| Block storage | 200 GB total, boot volumes included (~47–50 GB minimum each) | 3 VMs ≈ 150 GB, which leaves ~50 GB for one data volume. |
| Flexible load balancer | 1, **10 Mbps** | Plenty for a URL shortener: a redirect is about 300 bytes. |
| Network load balancer | 1 | Not needed yet. |
| Object Storage | 20 GB (Always Free–only accounts) | Database backups. |
| Outbound data | 10 TB/month | Not a concern. |
| **Idle reclamation** | VMs whose CPU, network and memory (A1 only) all stay under 20% at the 95th percentile for 7 days "may be reclaimed" | A quiet learning project *will* look idle. **Everything must be rebuildable from code, and the data must be backed up off the VM.** |

Not covered by Always Free, or unclear: the OCI container registry (we use GitHub's registry,
GHCR, which is free for public repos), and a NAT gateway (to verify; if it isn't free, VMs
get public IPs locked down by firewall rules instead).

**Safety net:** set a **$1 budget alert** in OCI on day one. If anything ever starts costing
money, you get an email.

## Topology (proposed)
```
 internet ──HTTP──► OCI Flexible Load Balancer (10 Mbps, public IP)
                      │ health check: GET /readyz
          ┌───────────┴───────────┐
          ▼                       ▼
   app-1 (A1, 1 OCPU, 6 GB)  app-2 (A1, 1 OCPU, 6 GB)      arm64
   docker compose:           docker compose:
     web ×2, worker            web ×2, scheduler
          │                       │
          └──────────┬────────────┘   private subnet traffic only
                     ▼
   data (E2.1.Micro, ⅛ OCPU, 1 GB)                        x86
     Postgres 17, data on a separate 50 GB block volume
     valkey-queue (noeviction, AOF)   valkey-cache (64 MB, allkeys-lru)
     nightly pg_dump → Object Storage
```
Why this split:
- The two app VMs make **horizontal scaling across machines** real. The load balancer
  takes the place of Caddy, and losing a VM must not cause an outage (to be tested).
- The data VM is the weakest machine. That's acceptable: thanks to the Stage 1 cache,
  most redirects never reach Postgres. Load testing will show where it saturates,
  which is a lesson in itself.
- Data lives on **its own block volume**, so the VM can be destroyed and rebuilt
  (reclaimed, resized, re-imaged) without losing the database.

- **Two Valkey instances, not one.** In Stage 1 a single Valkey (256 MB, `noeviction`)
  holds the redirect cache, the rate-limit counters *and* the click queue. `noeviction`
  is required for the queue (jobs must never be silently deleted), but it means cache
  entries are never evicted either. They're bounded only by their TTLs (measured: 128 B
  per typical link, 56 B per "not found" entry). If memory ever filled, Valkey would
  refuse *all* writes, and queued clicks would be lost along with cache writes. On a
  1 GB VM shared with Postgres, that risk becomes real. So:
  - `valkey-cache`: `maxmemory 64mb`, `maxmemory-policy allkeys-lru`, no persistence.
    A true fixed-memory cache: when full it evicts the least-recently-used links, and
    a miss just falls back to Postgres. Rate-limit counters live here too (losing one
    under memory pressure only makes the limit briefly more lenient).
  - `valkey-queue`: `noeviction` + AOF, the BullMQ queue only.
  - App change: a new `CACHE_VALKEY_URL` (falling back to `VALKEY_URL` when unset, so
    local dev keeps working with one instance). `/readyz` checks both. Compose mirrors
    the split, so local runs and OCI behave the same.
  - Memory budget on the data VM (1 GB): Postgres ~384 MB (`shared_buffers` 128 MB),
    valkey-cache 64 MB, valkey-queue ~64 MB, OS + Docker ~300 MB, plus a 1 GB swap file
    as a safety margin.

Alternatives considered:
- (a) Put the database on an A1 VM and run one app VM on the micro. That's asymmetric
  and the micro is too weak for web traffic.
- (b) One 2-OCPU A1 VM plus the micro. Simpler, but there's no multi-VM load balancing
  to learn from.

## Milestones
1. ✅ **CI (no OCI needed):** a GitHub Actions workflow that runs `npm run check` against
   Postgres and Valkey service containers on every push and PR. On `main` it builds the
   image natively on amd64 *and* arm64 runners (free for public repos) and publishes one
   multi-arch image to `ghcr.io/joeyvigil/url-shortener` (tags `sha-<commit>` and `main`).
2. **OCI account:** sign up (the home region is permanent, so pick one close to you; if A1
   capacity is short, retrying usually works). Then the $1 budget alert, an API key for
   Terraform, and the OCI CLI and Terraform both run through Docker (nothing installed).
3. **Terraform, network:** VCN, a public subnet for the load balancer, a private (or locked
   down) subnet for the VMs, firewall rules: LB → app on :3000, app → data on 5432/6379,
   SSH only from your IP. Remote state goes in Object Storage.
4. ✅ **Split Valkey (app + Compose, before OCI):** *(done; see run 4 in
   `docs/loadtest-results.md`)* add `CACHE_VALKEY_URL`, run a separate
   LRU-capped cache instance, and test that filling the cache evicts old links while the
   queue keeps accepting jobs. Re-run the Stage 1 load test to confirm nothing regressed.
5. **Terraform, compute:** the 3 VMs plus the data block volume. cloud-init installs
   Docker, mounts the volume, and writes each VM's compose file and env. Secrets
   (DB password, `IP_HASH_SECRET`) are generated by Terraform and never committed.
6. **Load balancer:** backend set = both app VMs (2 web containers each) with a `/readyz`
   health check. Prove it: `X-Served-By` alternates across VMs, and stopping one VM
   causes no errors.
7. **Continuous deployment:** after CI publishes an image, deploy over SSH: run migrations
   once, then update **one app VM at a time**, waiting for the load balancer to see it
   healthy before moving on (a rolling, zero-downtime deploy). Test it under a load test.
8. **Backups and restore drill:** nightly `pg_dump` to Object Storage with a retention
   policy. Then *actually* destroy the data VM, rebuild it with Terraform, and restore.
   A backup you've never restored is only a hope.
9. **Monitoring (free):** OCI's built-in VM metrics and alarms (CPU, memory, disk), LB
   health alarms, and an alert email when a backend goes unhealthy. App metrics (request
   rate, latency, queue depth) are designed here and wired in Stage 3.
10. **Load test from outside:** run k6 from the laptop against the LB's public IP, and record
   the results next to the Stage 1 numbers in `docs/loadtest-results.md`.
11. **README:** deployment section, the real architecture, and the cost breakdown (all $0).

## Out of scope (for now)
- Cloudflare and a domain/HTTPS. A domain costs ~$10/year; deferred. Plain HTTP via
  the load balancer's IP is fine for a learning project with no logins.
- Kubernetes (OKE) and autoscaling: Stage 3.
