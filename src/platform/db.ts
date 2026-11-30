import pg from "pg";
import { config } from "./config.ts";
import { moduleLogger } from "./logger.ts";

const log = moduleLogger("db");

// A pool keeps a few connections open and lends them out per query. Opening a new
// Postgres connection costs several ms (TCP + auth + a forked backend process), so
// reusing them is one of the biggest easy wins for throughput.
export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: config.DB_POOL_MAX,
  idleTimeoutMillis: 30_000,
  // If the pool is exhausted, fail after 5s instead of queueing requests forever.
  connectionTimeoutMillis: 5_000,
});

// An idle connection can die (e.g. Postgres restarts). Without this listener the
// 'error' event would crash the whole process; the pool replaces the client itself.
pool.on("error", (err) => log.error({ err }, "idle postgres client error"));

/** Run one parameterized query. Always pass user input via `params`, never in `text`. */
export function query<R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params: unknown[] = [],
) {
  return pool.query<R>(text, params);
}

/** Run `fn` inside BEGIN/COMMIT on a single connection; ROLLBACK if it throws. */
export async function withTransaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
