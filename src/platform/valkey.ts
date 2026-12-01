import { Redis } from "ioredis";
import { config } from "./config.ts";
import { moduleLogger } from "./logger.ts";

const log = moduleLogger("valkey");

// Two Valkey roles with OPPOSITE rules for when memory runs out:
//
//   cache (CACHE_VALKEY_URL): redirect cache + rate-limit counters. Everything here is
//     disposable, so it runs with a fixed memory cap and evicts the least-recently-used
//     keys (allkeys-lru). A lost entry just means one slower request.
//   queue (VALKEY_URL): the BullMQ click queue. Jobs exist nowhere else, so it must
//     NEVER evict (noeviction) and it persists to disk.
//
// One Valkey can only have one eviction policy, so in production these are separate
// instances (see docker-compose.yml). Locally CACHE_VALKEY_URL may be unset and both
// point to the same instance — fine for development.
//
// maxRetriesPerRequest: 1 — if Valkey is down, fail fast and fall back (e.g. go to
// Postgres) rather than hang a redirect while ioredis retries. BullMQ needs different
// settings, so the queue code opens its own connections from VALKEY_URL (queue.ts).
function connect(url: string, role: "cache" | "queue"): Redis {
  const client = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectionName: `shortener:${role}:${process.pid}`,
    // Connect on first command, so roles that never use a client (e.g. the worker
    // never touches the cache) don't open a connection to it at all.
    lazyConnect: true,
  });
  // Connection failures arrive as an AggregateError with an empty message, so log the code.
  client.on("error", (err: NodeJS.ErrnoException) =>
    log.warn({ role, code: err.code, err: err.message }, "valkey connection error"),
  );
  return client;
}

export const cacheValkey = connect(config.CACHE_VALKEY_URL ?? config.VALKEY_URL, "cache");
/** Only used for health checks; BullMQ manages its own queue connections. */
export const queueValkey = connect(config.VALKEY_URL, "queue");

export async function closeValkey(): Promise<void> {
  await Promise.all(
    [cacheValkey, queueValkey].map((c) =>
      // A client that never connected (status "wait") has nothing to flush.
      c.status === "wait" ? c.disconnect() : c.quit(),
    ),
  );
}
