import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../../../platform/config.ts";
import { checkRateLimit } from "../../../platform/rate-limit.ts";
import { publishClick } from "./click.ts";
import { CreateLinkBody } from "./schemas.ts";
import { createLink, getLink, resolveCode } from "./service.ts";

// Malformed codes in a URL are just "not found", not a 400.
const CodeParams = z.object({ code: z.string() });

export function linksRoutes(app: FastifyInstance) {
  app.post("/api/links", async (req, reply) => {
    // Rate limit before doing any work. req.ip is the real client (see trustProxy).
    const rl = await checkRateLimit(`create:${req.ip}`, config.RATE_LIMIT_CREATE_PER_MIN, 60);
    reply.header("RateLimit-Limit", rl.limit);
    reply.header("RateLimit-Remaining", rl.remaining);
    reply.header("RateLimit-Reset", rl.resetSeconds);
    if (!rl.allowed) {
      reply.header("Retry-After", rl.resetSeconds);
      return reply.status(429).send({ error: "rate_limited" });
    }

    const input = CreateLinkBody.parse(req.body);
    const result = await createLink(input);
    if (!result.ok) return reply.status(409).send({ error: "code_taken" });
    const { code, url } = result.link;
    return reply.status(201).send({ code, shortUrl: `${config.BASE_URL}/${code}`, url });
  });

  app.get("/api/links/:code", async (req, reply) => {
    const { code } = CodeParams.parse(req.params);
    const link = await getLink(code);
    if (!link) return reply.status(404).send({ error: "not_found" });
    return { code: link.code, url: link.url, createdAt: link.createdAt.toISOString() };
  });

  app.get("/:code", async (req, reply) => {
    const { code } = CodeParams.parse(req.params);
    const url = await resolveCode(code);
    if (!url) return reply.status(404).send({ error: "not_found" });
    // Not awaited: analytics picks this up in the background (see analytics module).
    publishClick(code, req);
    // 302 (temporary), not 301: browsers cache 301s forever and would skip us on
    // repeat clicks, so those clicks could never be counted (or the link changed).
    return reply.redirect(url, 302);
  });
}
