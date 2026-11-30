import {
  analyticsRoutes,
  startClickProducer,
  startClickWorker,
  startRollupScheduler,
} from "./modules/analytics/api.ts";
import { linksRoutes } from "./modules/links/api.ts";
import { config } from "./platform/config.ts";
import { pool } from "./platform/db.ts";
import { drainEvents } from "./platform/events.ts";
import { buildServer } from "./platform/http.ts";
import { moduleLogger } from "./platform/logger.ts";
import { installShutdownHandlers, onShutdown } from "./platform/shutdown.ts";
import { valkey } from "./platform/valkey.ts";
import { parseRole, type Role } from "./role.ts";

const log = moduleLogger("main");

// Shutdown runs these in REVERSE order of registration (see shutdown.ts), so each
// role registers its pieces from "deepest" to "outermost".
const starters: Record<Role, () => Promise<void>> = {
  web: async () => {
    const clicks = startClickProducer();
    onShutdown("clicks-queue", clicks.close);
    // After HTTP stops, let in-flight event handlers (queue adds) finish.
    onShutdown("events", drainEvents);
    const app = await buildServer([linksRoutes, analyticsRoutes]);
    // app.close() stops accepting new connections and waits for in-flight requests.
    onShutdown("http", () => app.close());
    await app.listen({ host: config.HOST, port: config.PORT });
  },

  worker: async () => {
    const worker = startClickWorker();
    onShutdown("click-worker", worker.close);
  },

  scheduler: async () => {
    const scheduler = startRollupScheduler(config.ROLLUP_INTERVAL_MS);
    onShutdown("rollup-scheduler", scheduler.close);
  },
};

const role = parseRole(process.argv.slice(2));
installShutdownHandlers();
// Registered first so they close last.
onShutdown("postgres", () => pool.end());
onShutdown("valkey", () => valkey.quit());

try {
  await starters[role]();
  log.info({ role }, "started");
} catch (err) {
  log.fatal({ err, role }, "failed to start");
  process.exit(1);
}
