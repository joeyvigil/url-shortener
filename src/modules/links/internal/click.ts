import { createHmac, randomUUID } from "node:crypto";
import { config } from "../../../platform/config.ts";
import { publish } from "../../../platform/events.ts";
import type { LinkClicked } from "../events.ts";

// Untrusted headers go into the database, so cap their size.
const MAX_HEADER_LENGTH = 1024;

/**
 * Why HMAC with a secret rather than plain sha256(ip)? There are only ~4 billion IPv4
 * addresses, so an attacker with the database could hash them all in minutes and
 * reverse every plain hash. Without the secret key, that isn't possible.
 */
export function hashIp(ip: string, secret: string = config.IP_HASH_SECRET): string {
  return createHmac("sha256", secret).update(ip).digest("hex").slice(0, 32);
}

function header(value: string | string[] | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  return v ? v.slice(0, MAX_HEADER_LENGTH) : null;
}

/** Fire-and-forget; never throws and never makes the redirect wait. */
export function publishClick(
  code: string,
  req: { ip: string; headers: Record<string, string | string[] | undefined> },
): void {
  const event: LinkClicked = {
    eventId: randomUUID(),
    code,
    at: new Date().toISOString(),
    referrer: header(req.headers.referer),
    userAgent: header(req.headers["user-agent"]),
    ipHash: hashIp(req.ip),
  };
  publish("link.clicked", event);
}
