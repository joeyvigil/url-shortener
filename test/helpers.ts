import { valkey } from "../src/platform/valkey.ts";

/**
 * Delete cache + rate-limit keys from the test Valkey DB between tests. (Not
 * FLUSHDB: the analytics tests have live BullMQ connections using the same DB.)
 */
export async function resetValkeyKeys(): Promise<void> {
  for (const pattern of ["links:*", "ratelimit:*"]) {
    const keys = await valkey.keys(pattern); // KEYS is fine on a tiny test DB, never in prod
    if (keys.length > 0) await valkey.del(...keys);
  }
}
