// Integration test: needs `npm run db:up` (real Postgres + Valkey, test database).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { pool } from "../src/platform/db.ts";
import { buildServer } from "../src/platform/http.ts";
import { closeValkey } from "../src/platform/valkey.ts";

const app = await buildServer([
  (a) => {
    a.post("/echo", async (req) => z.object({ n: z.number() }).parse(req.body));
    a.get("/boom", async () => {
      throw new Error("secret internal detail");
    });
  },
]);

beforeAll(() => app.ready());
afterAll(async () => {
  await app.close();
  await pool.end();
  await closeValkey();
});

describe("platform http", () => {
  it("GET /healthz is 200 and sets X-Served-By", async () => {
    const res = await app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-served-by"]).toBeTruthy();
  });

  it("GET /readyz reports postgres and valkey ok", async () => {
    const res = await app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ready: true,
      postgres: "ok",
      valkeyCache: "ok",
      valkeyQueue: "ok",
    });
  });

  it("turns Zod validation errors into 400", async () => {
    const res = await app.inject({ method: "POST", url: "/echo", payload: { n: "x" } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_request");
  });

  it("hides internal error details on 500", async () => {
    const res = await app.inject({ method: "GET", url: "/boom" });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain("secret");
  });
});
