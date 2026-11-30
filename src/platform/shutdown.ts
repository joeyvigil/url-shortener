import { moduleLogger } from "./logger.ts";

const log = moduleLogger("shutdown");

type Closer = { name: string; close: () => Promise<unknown> };
const closers: Closer[] = [];

/**
 * Register something to close on SIGTERM/SIGINT. Closers run in REVERSE order of
 * registration (like `defer`): things opened first (DB pool) close last, so the
 * HTTP server — registered last — stops accepting and drains requests while the
 * pool is still available to finish them.
 */
export function onShutdown(name: string, close: () => Promise<unknown>) {
  closers.push({ name, close });
}

// Docker sends SIGTERM, waits 10s, then SIGKILLs. Exit on our own before that.
const FORCE_EXIT_MS = 8_000;

export function installShutdownHandlers() {
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      log.warn({ signal }, "second signal, exiting immediately");
      process.exit(1);
    }
    shuttingDown = true;
    log.info({ signal }, "shutting down");
    setTimeout(() => {
      log.error("graceful shutdown timed out, forcing exit");
      process.exit(1);
    }, FORCE_EXIT_MS).unref();

    let exitCode = 0;
    for (const { name, close } of [...closers].reverse()) {
      try {
        await close();
        log.info({ resource: name }, "closed");
      } catch (err) {
        exitCode = 1;
        log.error({ err, resource: name }, "error while closing");
      }
    }
    process.exit(exitCode);
  };

  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}
