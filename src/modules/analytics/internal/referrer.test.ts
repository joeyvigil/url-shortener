import { describe, expect, it } from "vitest";
import { referrerHost } from "./referrer.ts";

describe("referrerHost", () => {
  it.each([
    ["https://www.google.com/search?q=secret", "google.com"],
    ["https://News.YCombinator.com/item?id=1", "news.ycombinator.com"],
    ["http://localhost:3000/page", "localhost"],
    [null, null],
    ["", null],
    ["not a url", null],
  ])("%s → %s", (raw, expected) => {
    expect(referrerHost(raw)).toBe(expected);
  });
});
