import { describe, expect, it } from "vitest";
import { GENERATED_CODE_LENGTH, generateCode, isValidCode } from "./code.ts";

describe("generateCode", () => {
  it("produces 7 base62 characters", () => {
    for (let i = 0; i < 1_000; i++) {
      expect(generateCode()).toMatch(/^[0-9A-Za-z]{7}$/);
    }
  });

  it("is effectively unique", () => {
    const codes = new Set(Array.from({ length: 10_000 }, generateCode));
    expect(codes.size).toBe(10_000);
  });

  it("uses the whole alphabet roughly evenly (no modulo bias)", () => {
    const counts = new Map<string, number>();
    const n = 20_000;
    for (let i = 0; i < n; i++) {
      for (const ch of generateCode()) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    expect(counts.size).toBe(62);
    const expected = (n * GENERATED_CODE_LENGTH) / 62; // ≈ 2258 each
    for (const c of counts.values()) {
      expect(c).toBeGreaterThan(expected * 0.85);
      expect(c).toBeLessThan(expected * 1.15);
    }
  });
});

describe("isValidCode", () => {
  it.each(["abcd", "aB3xY9k", "my-link_2", "x".repeat(32)])("accepts %s", (c) => {
    expect(isValidCode(c)).toBe(true);
  });
  it.each(["abc", "x".repeat(33), "has space", "a/b", "über", "healthz", "API"])(
    "rejects %s",
    (c) => expect(isValidCode(c)).toBe(false),
  );
});
