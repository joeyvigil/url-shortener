import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { linkExists } from "../../links/api.ts";
import { getStats } from "./repo.ts";

const CodeParams = z.object({ code: z.string() });

export function analyticsRoutes(app: FastifyInstance) {
  // Stats are updated by the scheduler about once a minute, so the newest clicks
  // show up with a delay of up to ~1.5 minutes. That's the trade-off for cheap reads.
  app.get("/api/links/:code/stats", async (req, reply) => {
    const { code } = CodeParams.parse(req.params);
    // Ask the links module (via its public API) — never query links.* from here.
    if (!(await linkExists(code))) return reply.status(404).send({ error: "not_found" });
    return { code, ...(await getStats(code)) };
  });
}
