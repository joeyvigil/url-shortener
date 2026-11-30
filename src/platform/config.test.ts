import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.ts";

const valid = {
  BASE_URL: "http://localhost:8080/",
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  VALKEY_URL: "redis://localhost:6379",
  IP_HASH_SECRET: "test-secret-at-least-16",
};

describe("parseConfig", () => {
  it("applies defaults and coerces numbers", () => {
    const c = parseConfig({ ...valid, PORT: "4000" });
    expect(c.PORT).toBe(4000);
    expect(c.DB_POOL_MAX).toBe(10);
    expect(c.BASE_URL).toBe("http://localhost:8080"); // trailing slash stripped
  });

  it("fails fast with a readable error", () => {
    expect(() => parseConfig({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    expect(() => parseConfig({ ...valid, PORT: "abc" })).toThrow(/PORT/);
  });
});
