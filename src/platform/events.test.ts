import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearSubscribers, drainEvents, publish, subscribe } from "./events.ts";

// Test-only event, added via the same declaration merging modules use.
declare module "./events.ts" {
  interface EventMap {
    "test.happened": { n: number };
  }
}

beforeEach(() => clearSubscribers());

describe("event bus", () => {
  it("delivers payloads to every subscriber", () => {
    const a = vi.fn();
    const b = vi.fn();
    subscribe("test.happened", a);
    subscribe("test.happened", b);
    publish("test.happened", { n: 1 });
    expect(a).toHaveBeenCalledWith({ n: 1 });
    expect(b).toHaveBeenCalledWith({ n: 1 });
  });

  it("publishing with no subscribers is fine", () => {
    expect(() => publish("test.happened", { n: 1 })).not.toThrow();
  });

  it("isolates failing subscribers from the publisher and from each other", async () => {
    const ok = vi.fn();
    subscribe("test.happened", () => {
      throw new Error("sync boom");
    });
    subscribe("test.happened", async () => {
      throw new Error("async boom");
    });
    subscribe("test.happened", ok);
    expect(() => publish("test.happened", { n: 2 })).not.toThrow();
    expect(ok).toHaveBeenCalled();
    await expect(drainEvents()).resolves.toBeUndefined();
  });

  it("does not wait for async handlers, but drainEvents does", async () => {
    let done = false;
    subscribe("test.happened", async () => {
      await new Promise((r) => setTimeout(r, 20));
      done = true;
    });
    publish("test.happened", { n: 3 });
    expect(done).toBe(false); // publish returned immediately
    await drainEvents();
    expect(done).toBe(true);
  });
});
