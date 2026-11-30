import { randomInt } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export const GENERATED_CODE_LENGTH = 7;

// Codes users may choose, and the shape any code in a URL must have.
export const CODE_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;

// Paths the app itself uses. Fastify matches static routes before `/:code`, so a
// link with one of these codes could never be reached.
export const RESERVED_CODES = new Set(["api", "healthz", "readyz", "favicon.ico", "robots.txt"]);

/**
 * 7 random base62 characters → 62^7 ≈ 3.5 trillion possible codes.
 * Uses the crypto RNG (unpredictable, so people can't enumerate other users'
 * links by guessing the next code) and randomInt (no modulo bias).
 */
export function generateCode(): string {
  let code = "";
  for (let i = 0; i < GENERATED_CODE_LENGTH; i++) code += BASE62[randomInt(BASE62.length)];
  return code;
}

export function isValidCode(code: string): boolean {
  return CODE_PATTERN.test(code) && !RESERVED_CODES.has(code.toLowerCase());
}
