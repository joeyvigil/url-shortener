import { moduleLogger } from "./logger.ts";
import { cacheValkey } from "./valkey.ts";

const log = moduleLogger("rate-limit");

export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the current window resets. */
  resetSeconds: number;
};

/**
 * Fixed-window counter in Valkey: one key per (bucket, window), e.g.
 * "ratelimit:create:203.0.113.7:29483712". Every replica increments the same key, so
 * the limit holds no matter which replica a request lands on. An in-memory counter
 * would let a client get limit × replicas.
 *
 * Fixed windows are simple, but they allow a burst of up to 2× the limit around a
 * window boundary (the end of one minute plus the start of the next). A sliding
 * window fixes that at the cost of more work; for a link-creation limit that's fine.
 */
export async function checkRateLimit(
  bucket: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const window = Math.floor(nowSec / windowSeconds);
  const resetSeconds = (window + 1) * windowSeconds - nowSec;
  const key = `ratelimit:${bucket}:${window}`;

  try {
    // MULTI makes INCR + EXPIRE atomic, so a key can never be left without a TTL.
    // (Valkey runs with noeviction, so a key without a TTL would stay forever.)
    // EXPIRE ... NX only sets the TTL the first time.
    const results = await cacheValkey.multi().incr(key).expire(key, windowSeconds, "NX").exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    return {
      allowed: count <= limit,
      limit,
      remaining: Math.max(0, limit - count),
      resetSeconds,
    };
  } catch (err) {
    // Counters live in the CACHE Valkey: if one is evicted under memory pressure, the
    // limit is briefly more lenient for that client — an acceptable failure mode.
    // Fail OPEN: if Valkey is down, let requests through rather than reject everyone.
    // A short gap in protection is better than a full outage of link creation.
    log.warn({ err: (err as Error).message, bucket }, "rate limit check failed; allowing");
    return { allowed: true, limit, remaining: limit, resetSeconds };
  }
}
