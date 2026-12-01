// End-to-end click pipeline against real Postgres + Valkey:
// redirect → event → BullMQ → worker batch insert → rollup → stats endpoint.
import { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  analyticsRoutes,
  startClickProducer,
  startClickWorker,
} from "../src/modules/analytics/api.ts";
import { insertClicks, rollupClicks } from "../src/modules/analytics/internal/repo.ts";
import { linksRoutes } from "../src/modules/links/api.ts";
import { config } from "../src/platform/config.ts";
import { pool } from "../src/platform/db.ts";
import { drainEvents } from "../src/platform/events.ts";
import { buildServer } from "../src/platform/http.ts";
import { closeValkey } from "../src/platform/valkey.ts";
import { resetValkeyKeys } from "./helpers.ts";

const app = await buildServer([linksRoutes, analyticsRoutes]);
const producer = startClickProducer();
const worker = startClickWorker();
const admin = new Queue("clicks", { connection: { url: config.VALKEY_URL } });

beforeAll(() => app.ready());
beforeEach(async () => {
  await resetValkeyKeys();
  await pool.query(`TRUNCATE links.links, analytics.clicks, analytics.daily_stats,
                    analytics.daily_referrers RESTART IDENTITY`);
  await pool.query("UPDATE analytics.rollup_state SET last_id = 0");
});
afterAll(async () => {
  await app.close();
  await drainEvents();
  await producer.close();
  await worker.close();
  await admin.obliterate({ force: true });
  await admin.close();
  await pool.end();
  await closeValkey();
});

async function clickCount(): Promise<number> {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM analytics.clicks");
  return rows[0].n;
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function createLink(customCode: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/links",
    payload: { url: "https://example.com", customCode },
  });
  expect(res.statusCode).toBe(201);
}

const click = (code: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: `/${code}`, headers });

describe("click pipeline", () => {
  it("records clicks and serves aggregated stats", async () => {
    await createLink("stats1");
    await click("stats1", { referer: "https://www.google.com/search?q=x" });
    await click("stats1", { referer: "https://google.com/" });
    await click("stats1", { "x-forwarded-for": "198.51.100.23" });
    await drainEvents();

    // The worker batches for up to 1s before inserting.
    await waitFor(async () => (await clickCount()) === 3);

    const { rows } = await pool.query("SELECT ip_hash, referrer FROM analytics.clicks");
    expect(rows.every((r) => /^[0-9a-f]{32}$/.test(r.ip_hash))).toBe(true);
    expect(rows.map((r) => r.referrer).sort()).toEqual(["google.com", "google.com", null]);

    // Before the rollup, stats are still empty: they only read aggregates.
    let stats = (await app.inject({ method: "GET", url: "/api/links/stats1/stats" })).json();
    expect(stats.totalClicks).toBe(0);

    expect(await rollupClicks(0)).toBe(3);
    expect(await rollupClicks(0)).toBe(0); // idempotent: nothing counted twice

    stats = (await app.inject({ method: "GET", url: "/api/links/stats1/stats" })).json();
    expect(stats.totalClicks).toBe(3);
    expect(stats.clicksPerDay).toHaveLength(30);
    expect(stats.clicksPerDay.at(-1)).toEqual({
      day: new Date().toISOString().slice(0, 10),
      clicks: 3,
    });
    expect(stats.topReferrers).toEqual([
      { referrer: "google.com", clicks: 2 },
      { referrer: "(direct)", clicks: 1 },
    ]);
  });

  it("stats 404 for unknown links; unknown codes don't record clicks", async () => {
    expect((await app.inject({ method: "GET", url: "/api/links/nope99/stats" })).statusCode).toBe(
      404,
    );
    expect((await click("nope99")).statusCode).toBe(404);
    await drainEvents();
    await new Promise((r) => setTimeout(r, 1_200)); // longer than one batch window
    expect(await clickCount()).toBe(0);
  });
});

describe("insertClicks", () => {
  it("ignores duplicate deliveries of the same event", async () => {
    const row = {
      eventId: "6f1c9a52-6a0e-4b8e-9b8a-0d3c1f6f2a10",
      code: "dup1",
      at: new Date().toISOString(),
      referrer: null,
      ua: null,
      ipHash: "x",
    };
    expect(await insertClicks([row])).toBe(1);
    expect(await insertClicks([row])).toBe(0);
    expect(await clickCount()).toBe(1);
  });
});

describe("rollupClicks", () => {
  it("skips clicks younger than the lag", async () => {
    await insertClicks([
      {
        eventId: "0b6f4f0e-3c55-4a44-a3f5-6a2a4c3b9d11",
        code: "lag1",
        at: new Date().toISOString(),
        referrer: null,
        ua: null,
        ipHash: "x",
      },
    ]);
    expect(await rollupClicks(30)).toBe(0); // just inserted → too fresh
    expect(await rollupClicks(0)).toBe(1);
  });
});
