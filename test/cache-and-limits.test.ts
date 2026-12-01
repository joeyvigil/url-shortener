// Milestone 7: cache-aside, negative caching, rate limiting, client IP handling.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { linksRoutes, resolveCode } from "../src/modules/links/api.ts";
import { config } from "../src/platform/config.ts";
import { pool } from "../src/platform/db.ts";
import { buildServer } from "../src/platform/http.ts";
import { checkRateLimit } from "../src/platform/rate-limit.ts";
import { cacheValkey, closeValkey, queueValkey } from "../src/platform/valkey.ts";
import { resetValkeyKeys } from "./helpers.ts";

const app = await buildServer([linksRoutes]);

beforeEach(async () => {
  await resetValkeyKeys();
  await pool.query("TRUNCATE links.links");
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await closeValkey();
});

const create = (payload: object, headers: Record<string, string> = {}) =>
  app.inject({ method: "POST", url: "/api/links", payload, headers });

describe("cache / queue Valkey split", () => {
  it("writes cache and rate-limit keys to the cache Valkey, never the queue Valkey", async () => {
    // In tests the two are different logical DBs (see vitest.config.ts).
    expect(config.CACHE_VALKEY_URL).not.toBe(config.VALKEY_URL);
    await create({ url: "https://split.example", customCode: "split1" });
    expect(await cacheValkey.exists("links:url:split1")).toBe(1);
    expect(await queueValkey.exists("links:url:split1")).toBe(0);
    expect(await cacheValkey.keys("ratelimit:create:*")).not.toHaveLength(0);
    expect(await queueValkey.keys("ratelimit:create:*")).toHaveLength(0);
  });
});

describe("redirect cache (cache-aside)", () => {
  it("serves redirects from Valkey without touching Postgres", async () => {
    await create({ url: "https://cached.example", customCode: "cached1" });
    expect(await cacheValkey.get("links:url:cached1")).toBe("https://cached.example");

    // Remove the row behind the cache's back: a redirect can now only succeed via cache.
    await pool.query("DELETE FROM links.links WHERE code = 'cached1'");
    const res = await app.inject({ method: "GET", url: "/cached1" });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("https://cached.example");
  });

  it("fills the cache on a miss, with a TTL of about an hour", async () => {
    await pool.query(
      "INSERT INTO links.links (code, url) VALUES ('fill1', 'https://fill.example')",
    );
    expect(await cacheValkey.get("links:url:fill1")).toBeNull();
    expect(await resolveCode("fill1")).toBe("https://fill.example");
    expect(await cacheValkey.get("links:url:fill1")).toBe("https://fill.example");
    const ttl = await cacheValkey.ttl("links:url:fill1");
    expect(ttl).toBeGreaterThan(3000);
    expect(ttl).toBeLessThanOrEqual(3960);
  });

  it("caches 'not found' briefly, and creating the code replaces it", async () => {
    expect((await app.inject({ method: "GET", url: "/later1" })).statusCode).toBe(404);
    expect(await cacheValkey.get("links:url:later1")).toBe(""); // negative entry
    const ttl = await cacheValkey.ttl("links:url:later1");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(66);

    // Without the overwrite in createLink, this link would 404 for up to a minute.
    await create({ url: "https://later.example", customCode: "later1" });
    expect((await app.inject({ method: "GET", url: "/later1" })).statusCode).toBe(302);
  });

  it("still redirects when the cache is unavailable", async () => {
    await create({ url: "https://resilient.example", customCode: "resil1" });
    await cacheValkey.del("links:url:resil1");
    cacheValkey.disconnect(); // simulate Valkey outage
    try {
      expect(await resolveCode("resil1")).toBe("https://resilient.example");
    } finally {
      await cacheValkey.connect();
    }
  });
});

describe("rate limiting", () => {
  it("allows `limit` requests per window, then denies", async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await checkRateLimit("test:a", 3, 60));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    const keys = await cacheValkey.keys("ratelimit:test:a:*");
    expect(keys).toHaveLength(1);
    expect(await cacheValkey.ttl(keys[0] as string)).toBeGreaterThan(0); // never leaks a key
  });

  it("returns 429 with Retry-After once a client exceeds the create limit", async () => {
    const limit = config.RATE_LIMIT_CREATE_PER_MIN;
    for (let i = 0; i < limit; i++) {
      const res = await create({ url: `https://rl.example/${i}` });
      expect(res.statusCode).toBe(201);
    }
    const blocked = await create({ url: "https://rl.example/over" });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(blocked.headers["ratelimit-remaining"]).toBe("0");
  });

  it("counts per client IP, and a spoofed X-Forwarded-For prefix doesn't help", async () => {
    const limit = config.RATE_LIMIT_CREATE_PER_MIN;
    // Our proxy appends the real IP as the LAST entry; the client controls the rest.
    const asClient = (spoofed: string) => ({ "x-forwarded-for": `${spoofed}, 203.0.113.50` });
    for (let i = 0; i < limit; i++) {
      await create({ url: `https://rl.example/${i}` }, asClient(`10.0.0.${i}`));
    }
    const blocked = await create({ url: "https://rl.example/x" }, asClient("10.9.9.9"));
    expect(blocked.statusCode).toBe(429);

    // A genuinely different client is unaffected.
    const other = await create(
      { url: "https://rl.example/y" },
      { "x-forwarded-for": "203.0.113.51" },
    );
    expect(other.statusCode).toBe(201);
  });
});
