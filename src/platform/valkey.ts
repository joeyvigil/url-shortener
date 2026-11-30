import { Redis } from "ioredis";
import { config } from "./config.ts";
import { moduleLogger } from "./logger.ts";

const log = moduleLogger("valkey");

// Shared connection for normal commands (cache, rate limiting). Valkey is
// single-threaded and very fast, and ioredis pipelines commands over one socket,
// so one connection per process is plenty.
//
// maxRetriesPerRequest: 1 — if Valkey is down we'd rather fail fast and fall back
// (e.g. go to Postgres) than hang a redirect for seconds while ioredis retries.
// (BullMQ needs different settings, so the queue creates its own connections.)
export const valkey = new Redis(config.VALKEY_URL, {
  maxRetriesPerRequest: 1,
  connectionName: `shortener:${process.pid}`,
});

// Without a listener, ioredis prints "Unhandled error event" on every reconnect attempt.
// Connection failures arrive as an AggregateError with an empty message, so log the code.
valkey.on("error", (err: NodeJS.ErrnoException) =>
  log.warn({ code: err.code, err: err.message }, "valkey connection error"),
);
