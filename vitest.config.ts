import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Integration tests talk to the Postgres/Valkey from `npm run db:up`, using .env.
// (In CI, the same variables come from the environment instead.)
const dotenv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    env: { ...dotenv, LOG_LEVEL: "warn" },
    // Integration tests share one Postgres/Valkey, so don't run files in parallel.
    fileParallelism: false,
  },
});
