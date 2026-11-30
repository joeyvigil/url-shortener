import { linksRoutes } from "./modules/links/api.ts";
import { config } from "./platform/config.ts";
import { pool } from "./platform/db.ts";
import { buildServer } from "./platform/http.ts";
import { moduleLogger } from "./platform/logger.ts";
import { installShutdownHandlers, onShutdown } from "./platform/shutdown.ts";
import { valkey } from "./platform/valkey.ts";
import { parseRole, type Role } from "./role.ts";

const log = moduleLogger("main");

async function startWeb() {
  const app = await buildServer([linksRoutes]);
  // app.close() stops accepting new connections and waits for in-flight requests.
  onShutdown("http", () => app.close());
  await app.listen({ host: config.HOST, port: config.PORT });
}

const starters: Record<Role, () => Promise<void>> = {
  web: startWeb,
  worker: async () => log.warn("worker role arrives in milestone 5"),
  scheduler: async () => log.warn("scheduler role arrives in milestone 5"),
};

const role = parseRole(process.argv.slice(2));
installShutdownHandlers();
// Registered first so they close last (see shutdown.ts).
onShutdown("postgres", () => pool.end());
onShutdown("valkey", () => valkey.quit());

try {
  await starters[role]();
  log.info({ role }, "started");
} catch (err) {
  log.fatal({ err, role }, "failed to start");
  process.exit(1);
}
