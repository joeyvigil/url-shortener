// All SQL for the analytics module.
import { query, withTransaction } from "../../../platform/db.ts";

export type ClickRow = {
  eventId: string;
  code: string;
  at: string;
  referrer: string | null;
  ua: string | null;
  ipHash: string;
};

// Any insert that runs longer is aborted. The rollup's safety margin depends on this
// bound (see ROLLUP_LAG_SECONDS below).
const INSERT_STATEMENT_TIMEOUT = "10s";

/**
 * Insert many clicks with ONE statement. Each column is sent as a single array
 * parameter and `unnest` turns the arrays back into rows. That's 6 parameters no
 * matter how many rows — versus building "($1,$2,...),($7,$8,...)" with thousands of
 * placeholders (Postgres allows at most 65,535 parameters per query).
 */
export async function insertClicks(rows: ClickRow[]): Promise<number> {
  return withTransaction(async (client) => {
    await client.query(`SET LOCAL statement_timeout = '${INSERT_STATEMENT_TIMEOUT}'`);
    const result = await client.query(
      `INSERT INTO analytics.clicks (event_id, code, at, referrer, ua, ip_hash)
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::text[])
       ON CONFLICT (event_id) DO NOTHING`,
      [
        rows.map((r) => r.eventId),
        rows.map((r) => r.code),
        rows.map((r) => r.at),
        rows.map((r) => r.referrer),
        rows.map((r) => r.ua),
        rows.map((r) => r.ipHash),
      ],
    );
    return result.rowCount ?? 0;
  });
}

/**
 * Only roll up clicks written at least this long ago. Why?
 *
 * `id` comes from a sequence, handed out when a row is INSERTED, not when its
 * transaction COMMITS. So batch A can take id 100, batch B id 101, and B can commit
 * first. If the rollup ran right then, it would see 101, move the watermark past
 * 100, and A's rows — committed a moment later — would never be counted.
 *
 * Every insert is capped by statement_timeout (10s), so a row can only stay
 * invisible for ≤10s after it gets its id. Waiting 30s (more than twice that) means
 * that every row with an id at or below the watermark has finished committing.
 */
export const ROLLUP_LAG_SECONDS = 30;

/**
 * Move new clicks into daily_stats / daily_referrers. Returns how many clicks were
 * rolled up. Safe to run repeatedly or concurrently: everything happens in one
 * transaction that locks the watermark row, so each click is counted exactly once.
 */
export async function rollupClicks(lagSeconds = ROLLUP_LAG_SECONDS): Promise<number> {
  return withTransaction(async (client) => {
    // FOR UPDATE: a second rollup running at the same time waits here, then sees the
    // already-advanced watermark — so nothing is double counted.
    const state = await client.query<{ last_id: string }>(
      "SELECT last_id FROM analytics.rollup_state WHERE name = 'clicks' FOR UPDATE",
    );
    const lastId = state.rows[0]?.last_id ?? "0"; // bigint arrives as a string (see stats)

    const bounds = await client.query<{ hi: string | null }>(
      `SELECT max(id) AS hi FROM analytics.clicks
       WHERE id > $1 AND inserted_at < now() - make_interval(secs => $2)`,
      [lastId, lagSeconds],
    );
    const hi = bounds.rows[0]?.hi;
    if (!hi) return 0;

    // Days are UTC so every replica and the stats endpoint agree on day boundaries.
    await client.query(
      `INSERT INTO analytics.daily_stats (code, day, clicks)
       SELECT code, (at AT TIME ZONE 'UTC')::date, count(*)
       FROM analytics.clicks WHERE id > $1 AND id <= $2
       GROUP BY 1, 2
       ON CONFLICT (code, day) DO UPDATE SET clicks = daily_stats.clicks + EXCLUDED.clicks`,
      [lastId, hi],
    );
    await client.query(
      `INSERT INTO analytics.daily_referrers (code, day, referrer, clicks)
       SELECT code, (at AT TIME ZONE 'UTC')::date, coalesce(referrer, '(direct)'), count(*)
       FROM analytics.clicks WHERE id > $1 AND id <= $2
       GROUP BY 1, 2, 3
       ON CONFLICT (code, day, referrer)
         DO UPDATE SET clicks = daily_referrers.clicks + EXCLUDED.clicks`,
      [lastId, hi],
    );
    const counted = await client.query<{ n: string }>(
      "SELECT count(*) AS n FROM analytics.clicks WHERE id > $1 AND id <= $2",
      [lastId, hi],
    );
    await client.query("UPDATE analytics.rollup_state SET last_id = $1 WHERE name = 'clicks'", [
      hi,
    ]);
    return Number(counted.rows[0]?.n ?? 0);
  });
}

export type Stats = {
  totalClicks: number;
  clicksPerDay: { day: string; clicks: number }[];
  topReferrers: { referrer: string; clicks: number }[];
};

const STATS_DAYS = 30;

/**
 * Reads only the pre-aggregated tables. Two pg details:
 * - bigint/sum come back as strings (JS numbers can't hold every 64-bit int), so we
 *   convert with Number() — fine for click counts.
 * - `date` columns would become JS Dates at *local* midnight, which shifts days in
 *   some time zones; returning text via to_char avoids that.
 */
export async function getStats(code: string): Promise<Stats> {
  const [total, perDay, referrers] = await Promise.all([
    query<{ total: string }>(
      "SELECT coalesce(sum(clicks), 0) AS total FROM analytics.daily_stats WHERE code = $1",
      [code],
    ),
    // generate_series produces every day in the range, so days with no clicks show 0.
    query<{ day: string; clicks: string }>(
      `WITH today AS (SELECT (now() AT TIME ZONE 'UTC')::date AS d)
       SELECT to_char(g.day, 'YYYY-MM-DD') AS day, coalesce(s.clicks, 0) AS clicks
       FROM today,
            generate_series(today.d - ($2::int - 1), today.d, interval '1 day') AS g(day)
       LEFT JOIN analytics.daily_stats s ON s.code = $1 AND s.day = g.day::date
       ORDER BY g.day`,
      [code, STATS_DAYS],
    ),
    query<{ referrer: string; clicks: string }>(
      `SELECT referrer, sum(clicks) AS clicks FROM analytics.daily_referrers
       WHERE code = $1 AND day > (now() AT TIME ZONE 'UTC')::date - $2::int
       GROUP BY referrer ORDER BY sum(clicks) DESC, referrer LIMIT 10`,
      [code, STATS_DAYS],
    ),
  ]);
  return {
    totalClicks: Number(total.rows[0]?.total ?? 0),
    clicksPerDay: perDay.rows.map((r) => ({ day: r.day, clicks: Number(r.clicks) })),
    topReferrers: referrers.rows.map((r) => ({ referrer: r.referrer, clicks: Number(r.clicks) })),
  };
}
