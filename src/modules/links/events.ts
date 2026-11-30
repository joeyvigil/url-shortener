// Events published by the links module. Other modules may import this file.

/** A short link was followed. Published on every successful redirect. */
export type LinkClicked = {
  /** Unique per click, so consumers can safely ignore duplicate deliveries. */
  eventId: string;
  code: string;
  /** ISO 8601 timestamp of the click. */
  at: string;
  /** Raw Referer header, if any. */
  referrer: string | null;
  userAgent: string | null;
  /**
   * HMAC of the client IP. The raw IP never leaves the web process: it isn't put in
   * the queue, logs of the job, or the database. Hashing still lets analytics count
   * unique visitors later.
   */
  ipHash: string;
};

// Register the event with the platform's typed event bus (see platform/events.ts).
declare module "../../platform/events.ts" {
  interface EventMap {
    "link.clicked": LinkClicked;
  }
}
