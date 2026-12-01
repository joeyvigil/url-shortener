import { cacheValkey } from "../src/platform/valkey.ts";

/**
 * Delete cache + rate-limit keys from the test cache DB between tests. (Not FLUSHDB:
 * in CI/dev the cache may share a server with the queue's live BullMQ connections.)
 */
export async function resetValkeyKeys(): Promise<void> {
  for (const pattern of ["links:*", "ratelimit:*"]) {
    const keys = await cacheValkey.keys(pattern); // KEYS is fine on a tiny test DB, never in prod
    if (keys.length > 0) await cacheValkey.del(...keys);
  }
}
