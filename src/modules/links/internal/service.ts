import { getCachedUrl, rememberUrl } from "./cache.ts";
import { generateCode, isValidCode } from "./code.ts";
import * as repo from "./repo.ts";
import type { CreateLinkInput } from "./schemas.ts";

export type Link = repo.LinkRow;

export type CreateLinkResult = { ok: true; link: Link } | { ok: false; reason: "code_taken" };

// With 3.5 trillion codes a collision is very rare until the table is huge, and
// needing 5 in a row is practically impossible — if it happens, something is wrong.
const MAX_GENERATE_ATTEMPTS = 5;

export async function createLink(
  input: CreateLinkInput,
  // Injectable so tests can force collisions.
  generate: () => string = generateCode,
): Promise<CreateLinkResult> {
  if (input.customCode) {
    const link = await repo.insertLink(input.customCode, input.url);
    if (!link) return { ok: false, reason: "code_taken" };
    // Overwrites any cached "not found" for this code (someone may have tried it
    // before it existed), and pre-warms the cache for the first click.
    await rememberUrl(link.code, link.url);
    return { ok: true, link };
  }

  for (let attempt = 1; attempt <= MAX_GENERATE_ATTEMPTS; attempt++) {
    const code = generate();
    if (!isValidCode(code)) continue; // e.g. randomly generated "healthz"
    const link = await repo.insertLink(code, input.url);
    if (link) {
      await rememberUrl(link.code, link.url);
      return { ok: true, link };
    }
  }
  throw new Error(`Could not generate a unique code after ${MAX_GENERATE_ATTEMPTS} attempts`);
}

export function getLink(code: string): Promise<Link | null> {
  if (!isValidCode(code)) return Promise.resolve(null); // skip the DB for impossible codes
  return repo.findByCode(code);
}

/** Target URL for a code, or null. The redirect hot path: cache-aside via Valkey. */
export async function resolveCode(code: string): Promise<string | null> {
  if (!isValidCode(code)) return null;
  const cached = await getCachedUrl(code);
  if (cached.hit) return cached.url;
  const url = (await repo.findByCode(code))?.url ?? null;
  await rememberUrl(code, url);
  return url;
}

/** Uses the same cache as redirects, so the stats endpoint rarely touches links.* tables. */
export async function linkExists(code: string): Promise<boolean> {
  return (await resolveCode(code)) !== null;
}
