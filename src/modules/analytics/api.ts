// Public API of the analytics module.
export {
  type Stoppable,
  startClickProducer,
  startClickWorker,
  startRollupScheduler,
} from "./internal/clicks.ts";
export { analyticsRoutes } from "./internal/routes.ts";
