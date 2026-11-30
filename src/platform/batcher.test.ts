import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Batcher } from "./batcher.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Batcher", () => {
  it("flushes immediately when maxSize is reached", async () => {
    const flushed: number[][] = [];
    const b = new Batcher<number>(async (xs) => void flushed.push(xs), {
      maxSize: 3,
      maxWaitMs: 1000,
    });
    const ps = [b.add(1), b.add(2), b.add(3)];
    await Promise.all(ps);
    expect(flushed).toEqual([[1, 2, 3]]);
  });

  it("flushes a partial batch after maxWaitMs", async () => {
    const flushFn = vi.fn(async (_xs: number[]) => {});
    const b = new Batcher<number>(flushFn, { maxSize: 100, maxWaitMs: 1000 });
    const p = b.add(1);
    void b.add(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(flushFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(flushFn).toHaveBeenCalledExactlyOnceWith([1, 2]);
  });

  it("starts a fresh batch (and timer) after each flush", async () => {
    const flushed: number[][] = [];
    const b = new Batcher<number>(async (xs) => void flushed.push(xs), {
      maxSize: 2,
      maxWaitMs: 50,
    });
    await Promise.all([b.add(1), b.add(2)]);
    const p = b.add(3);
    await vi.advanceTimersByTimeAsync(50);
    await p;
    expect(flushed).toEqual([[1, 2], [3]]);
  });

  it("rejects every item in a batch when the flush fails", async () => {
    const b = new Batcher<number>(
      async () => {
        throw new Error("db down");
      },
      { maxSize: 2, maxWaitMs: 1000 },
    );
    const results = await Promise.allSettled([b.add(1), b.add(2)]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  });

  it("flush() empties the buffer on demand (used at shutdown)", async () => {
    const flushFn = vi.fn(async (_xs: number[]) => {});
    const b = new Batcher<number>(flushFn, { maxSize: 100, maxWaitMs: 60_000 });
    const p = b.add(1);
    await b.flush();
    await p;
    expect(flushFn).toHaveBeenCalledExactlyOnceWith([1]);
    expect(b.size).toBe(0);
  });
});
