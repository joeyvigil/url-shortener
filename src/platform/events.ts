import { moduleLogger } from "./logger.ts";

const log = moduleLogger("events");

/**
 * Map of event name → payload type. It's empty here on purpose: platform must not
 * know about modules. Each module ADDS its events from its own events.ts using
 * TypeScript "declaration merging":
 *
 *   declare module "../../platform/events.ts" {
 *     interface EventMap { "link.clicked": LinkClicked }
 *   }
 *
 * After that, publish("link.clicked", ...) and subscribe("link.clicked", ...) are
 * fully type-checked everywhere.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by modules via declaration merging
export interface EventMap {}

export type EventName = keyof EventMap;
type Handler<K extends EventName> = (payload: EventMap[K]) => unknown;

const handlers = new Map<EventName, Handler<never>[]>();
// Handler promises still running, so shutdown can wait for them (see drainEvents).
const pending = new Set<Promise<unknown>>();

export function subscribe<K extends EventName>(name: K, handler: Handler<K>): void {
  const list = handlers.get(name) ?? [];
  list.push(handler as Handler<never>);
  handlers.set(name, list);
}

/**
 * Fire-and-forget: returns immediately and never throws. The publisher doesn't need
 * an answer and must not be slowed down or broken by a subscriber (e.g. the redirect
 * must still work if recording the click fails). Subscriber errors are only logged.
 *
 * This bus is in-process: it only reaches subscribers in the same process. Anything
 * that must survive a crash or be shared across replicas goes into the queue — which
 * is exactly what the analytics subscriber does.
 */
export function publish<K extends EventName>(name: K, payload: EventMap[K]): void {
  for (const handler of handlers.get(name) ?? []) {
    try {
      const result = (handler as Handler<K>)(payload);
      if (result instanceof Promise) {
        const tracked = result
          .catch((err) => log.error({ err, event: name }, "async event handler failed"))
          .finally(() => pending.delete(tracked));
        pending.add(tracked);
      }
    } catch (err) {
      log.error({ err, event: name }, "event handler failed");
    }
  }
}

/** Wait for in-flight async handlers. Called on shutdown so we don't drop events. */
export async function drainEvents(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled([...pending]);
}

/** Test helper: remove all subscribers. */
export function clearSubscribers(): void {
  handlers.clear();
}
