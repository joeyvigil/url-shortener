import { describe, expect, it } from "vitest";
import { parseRole } from "./main.ts";

describe("parseRole", () => {
  it("accepts a valid role", () => {
    expect(parseRole(["--role=worker"])).toBe("worker");
  });
  it("rejects a missing or unknown role", () => {
    expect(() => parseRole([])).toThrow();
    expect(() => parseRole(["--role=nope"])).toThrow();
  });
});
