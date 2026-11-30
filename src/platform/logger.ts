import { hostname } from "node:os";
import { pino } from "pino";
import { config } from "./config.ts";

// Structured JSON logs. Every log line should say which module wrote it, so always
// log through `moduleLogger("links")` etc. rather than the root logger.
export const logger = pino({
  level: config.LOG_LEVEL,
  base: { pid: process.pid, hostname: hostname() },
});

export function moduleLogger(module: string) {
  return logger.child({ module });
}
