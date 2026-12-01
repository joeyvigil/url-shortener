// Cache-aside for code → URL lookups, the redirect hot path.
//
//   1. Look in Valkey.  Hit → done (no Postgres at all).
//   2. Miss → query Postgres, then store the answer in Valkey for next time.
//
// Links never change after creation, so a cached URL can't go stale. Memory is bounded
// twice: by TTLs, and by the cache Valkey's own cap (it evicts least-recently-used keys
// when full). The TTLs still matter in dev, where cache and queue may share a
// noeviction instance.
import { moduleLogger } from "../../../platform/logger.ts";
import { cacheValkey } from "../../../platform/valkey.ts";

const log = moduleLogger("links");

const HIT_TTL_SECONDS = 60 * 60;
// Unknown codes are cached too ("negative caching"), so a bot hammering random codes
// costs a Valkey lookup instead of a Postgres query. Kept short in case the code is
// created soon after (createLink also overwrites it — see rememberUrl).
const MISS_TTL_SECONDS = 60;
// Stored for "known not to exist". Real values are URLs, which are never empty.
const NOT_FOUND = "";

const key = (code: string) => `links:url:${code}`;

export type CacheLookup = { hit: true; url: string | null } | { hit: false };

export async function getCachedUrl(code: string): Promise<CacheLookup> {
  try {
    const value = await cacheValkey.get(key(code));
    if (value === null) return { hit: false };
    return { hit: true, url: value === NOT_FOUND ? null : value };
  } catch (err) {
    // If Valkey is down, behave like a miss: slower (Postgres), but redirects still work.
    log.warn({ err: (err as Error).message }, "cache read failed");
    return { hit: false };
  }
}

export async function rememberUrl(code: string, url: string | null): Promise<void> {
  // ±10% jitter so keys written at the same moment (e.g. after a restart) don't all
  // expire at the same moment and send a burst of misses to Postgres together.
  const base = url === null ? MISS_TTL_SECONDS : HIT_TTL_SECONDS;
  const ttl = Math.round(base * (0.9 + Math.random() * 0.2));
  try {
    await cacheValkey.set(key(code), url ?? NOT_FOUND, "EX", ttl);
  } catch (err) {
    log.warn({ err: (err as Error).message }, "cache write failed");
  }
}
