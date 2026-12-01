// Integration tests for the links module: real HTTP routes, real Postgres.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createLink, linkExists, linksRoutes } from "../src/modules/links/api.ts";
import { pool } from "../src/platform/db.ts";
import { buildServer } from "../src/platform/http.ts";
import { closeValkey } from "../src/platform/valkey.ts";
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

const create = (payload: object) => app.inject({ method: "POST", url: "/api/links", payload });

describe("POST /api/links", () => {
  it("creates a link with a generated code", async () => {
    const res = await create({ url: "https://example.com/some/page" });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.code).toMatch(/^[0-9A-Za-z]{7}$/);
    expect(body.shortUrl).toBe(`http://short.test/${body.code}`);
    expect(body.url).toBe("https://example.com/some/page");
  });

  it("accepts a custom code, and 409s when it's taken", async () => {
    const first = await create({ url: "https://a.example", customCode: "my-link" });
    expect(first.statusCode).toBe(201);
    expect(first.json().code).toBe("my-link");

    const second = await create({ url: "https://b.example", customCode: "my-link" });
    expect(second.statusCode).toBe(409);
  });

  it("400s on invalid input", async () => {
    expect((await create({ url: "javascript:alert(1)" })).statusCode).toBe(400);
    expect((await create({ url: "https://a.example", customCode: "x" })).statusCode).toBe(400);
    expect((await create({})).statusCode).toBe(400);
    const notJson = await app.inject({
      method: "POST",
      url: "/api/links",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(notJson.statusCode).toBe(400);
  });
});

describe("collision handling", () => {
  it("retries with a new code when the generated one is taken", async () => {
    await createLink({ url: "https://first.example", customCode: "AAAAAAA" });
    const codes = ["AAAAAAA", "AAAAAAA", "BBBBBBB"];
    let calls = 0;
    const result = await createLink({ url: "https://second.example" }, () => codes[calls++] ?? "");
    expect(result).toMatchObject({ ok: true, link: { code: "BBBBBBB" } });
    expect(calls).toBe(3);
  });

  it("gives up after repeated collisions", async () => {
    await createLink({ url: "https://first.example", customCode: "AAAAAAA" });
    await expect(createLink({ url: "https://x.example" }, () => "AAAAAAA")).rejects.toThrow(
      /unique code/,
    );
  });
});

describe("GET /:code and GET /api/links/:code", () => {
  it("redirects with 302 and returns link info", async () => {
    const { code } = (await create({ url: "https://example.com/target" })).json();

    const redirect = await app.inject({ method: "GET", url: `/${code}` });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe("https://example.com/target");

    const info = await app.inject({ method: "GET", url: `/api/links/${code}` });
    expect(info.statusCode).toBe(200);
    expect(info.json()).toMatchObject({ code, url: "https://example.com/target" });
    expect(new Date(info.json().createdAt).getTime()).not.toBeNaN();

    expect(await linkExists(code)).toBe(true);
  });

  it("404s for unknown or malformed codes", async () => {
    for (const path of ["/nope1234", "/x", "/api/links/nope1234", "/api/links/bad%20code"]) {
      const res = await app.inject({ method: "GET", url: path });
      expect(res.statusCode, path).toBe(404);
    }
    expect(await linkExists("nope1234")).toBe(false);
  });

  it("doesn't shadow health routes", async () => {
    expect((await app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
  });
});
