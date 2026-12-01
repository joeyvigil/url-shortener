import { hostname } from "node:os";
import Fastify, { type FastifyBaseLogger, type FastifyInstance, LogController } from "fastify";
import { ZodError } from "zod";
import { config } from "./config.ts";
import { pool } from "./db.ts";
import { moduleLogger } from "./logger.ts";
import { cacheValkey, queueValkey } from "./valkey.ts";

const HOSTNAME = hostname();
const SLOW_REQUEST_MS = 500;
// Typed as Fastify's logger interface so the app keeps Fastify's default generics.
const httpLog: FastifyBaseLogger = moduleLogger("http");

/** A module registers its routes by exporting one of these from its api.ts. */
export type RouteRegistrar = (app: FastifyInstance) => void | Promise<void>;

export async function buildServer(registrars: RouteRegistrar[] = []): Promise<FastifyInstance> {
  const app = Fastify({
    loggerInstance: httpLog,
    // We sit behind exactly ONE proxy (Caddy, later the OCI load balancer), so take
    // the client IP from the last X-Forwarded-For entry — the one our proxy added.
    // `true` would trust the whole header, and the left part is written by the client:
    // anyone could claim any IP and walk around the per-IP rate limit.
    // (hop 0 = the proxy that connected to us; trust it and nothing further back.)
    trustProxy: (_address, hop) => hop < 1,
    logController: new LogController({ disableRequestLogging: !config.LOG_REQUESTS }),
  });

  if (!config.LOG_REQUESTS) {
    // Even with per-request logs off, keep the ones you'd want during an incident.
    app.addHook("onResponse", async (req, reply) => {
      const ms = reply.elapsedTime;
      if (reply.statusCode >= 500 || ms > SLOW_REQUEST_MS) {
        req.log.warn(
          { method: req.method, url: req.url, statusCode: reply.statusCode, ms },
          "slow or failed request",
        );
      }
    });
  }

  // Shows which replica answered — handy for watching load balancing work.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("X-Served-By", HOSTNAME);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: "invalid_request", issues: err.issues });
    }
    // JS can throw anything, so Fastify types `err` as unknown. Fastify's own errors
    // (e.g. malformed JSON body → 400) carry a statusCode; everything else is a 500.
    const e = err instanceof Error ? (err as Error & { statusCode?: unknown }) : undefined;
    const status = typeof e?.statusCode === "number" ? e.statusCode : 500;
    if (status >= 500) req.log.error({ err }, "unhandled error");
    // Never leak internal error messages to clients on 5xx.
    return reply.status(status).send({ error: status >= 500 || !e ? "internal_error" : e.message });
  });

  // Liveness: "is the process alive?" Must not touch dependencies — if Postgres is
  // down, restarting this container won't help, so liveness should still pass.
  app.get("/healthz", async () => ({ status: "ok" }));

  // Readiness: "can I serve traffic?" The load balancer stops sending us requests
  // while this fails, e.g. during startup or if we lose the DB.
  app.get("/readyz", async (_req, reply) => {
    const checks = await Promise.allSettled([
      withTimeout(pool.query("SELECT 1"), 1_000),
      withTimeout(cacheValkey.ping(), 1_000),
      withTimeout(queueValkey.ping(), 1_000),
    ]);
    const [postgres, valkeyCache, valkeyQueue] = checks.map((c) =>
      c.status === "fulfilled" ? "ok" : "down",
    );
    const ready = checks.every((c) => c.status === "fulfilled");
    return reply.status(ready ? 200 : 503).send({ ready, postgres, valkeyCache, valkeyQueue });
  });

  for (const register of registrars) await register(app);
  return app;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms).unref()),
  ]);
}
