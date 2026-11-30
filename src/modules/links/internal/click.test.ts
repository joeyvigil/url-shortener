import { describe, expect, it } from "vitest";
import { hashIp } from "./click.ts";

describe("hashIp", () => {
  it("is stable for the same IP and secret", () => {
    expect(hashIp("203.0.113.7", "secret-a")).toBe(hashIp("203.0.113.7", "secret-a"));
  });

  it("differs per IP and per secret", () => {
    expect(hashIp("203.0.113.7", "secret-a")).not.toBe(hashIp("203.0.113.8", "secret-a"));
    expect(hashIp("203.0.113.7", "secret-a")).not.toBe(hashIp("203.0.113.7", "secret-b"));
  });

  it("does not contain the raw IP", () => {
    const h = hashIp("203.0.113.7", "secret-a");
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(h).not.toContain("203");
  });
});
