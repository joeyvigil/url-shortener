import { describe, expect, it } from "vitest";
import { CreateLinkBody } from "./schemas.ts";

const ok = (body: unknown) => CreateLinkBody.safeParse(body).success;

describe("CreateLinkBody", () => {
  it.each([
    "https://example.com",
    "http://example.com/path?q=1#frag",
    "https://sub.example.co.uk:8443/a/b",
    "  https://example.com  ", // trimmed
  ])("accepts %s", (url) => expect(ok({ url })).toBe(true));

  it.each([
    "",
    "example.com", // no scheme
    "ftp://example.com",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    `https://example.com/${"a".repeat(2048)}`,
  ])("rejects %s", (url) => expect(ok({ url })).toBe(false));

  it("rejects missing or non-string url", () => {
    expect(ok({})).toBe(false);
    expect(ok({ url: 42 })).toBe(false);
  });

  it("validates customCode", () => {
    expect(ok({ url: "https://a.com", customCode: "my-code" })).toBe(true);
    expect(ok({ url: "https://a.com", customCode: "ab" })).toBe(false);
    expect(ok({ url: "https://a.com", customCode: "bad code" })).toBe(false);
    expect(ok({ url: "https://a.com", customCode: "readyz" })).toBe(false);
  });
});
