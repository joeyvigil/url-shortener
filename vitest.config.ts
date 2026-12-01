import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Tests reuse the Compose Postgres/Valkey from `npm run db:up` but NOT your dev data:
// they use a separate `<db>_test` database and Valkey logical DBs 1-2, which tests are
// free to wipe. (In CI the same variables come from the environment instead.)
const dotenv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
const base = { ...dotenv, ...process.env } as Record<string, string | undefined>;

const testDbUrl = new URL(base.DATABASE_URL ?? "postgres://shortener:shortener@localhost:5432/x");
testDbUrl.pathname = `${testDbUrl.pathname.replace(/_test$/, "")}_test`;
const testValkeyUrl = new URL(base.VALKEY_URL ?? "redis://localhost:6379");
testValkeyUrl.pathname = "/1"; // queue
// The cache gets its own logical DB, so tests prove cache traffic really goes through
// CACHE_VALKEY_URL — even though CI only runs a single Valkey server.
const testCacheValkeyUrl = new URL(testValkeyUrl);
testCacheValkeyUrl.pathname = "/2";

const testEnv = {
  ...dotenv,
  BASE_URL: "http://short.test",
  NODE_ENV: "test",
  LOG_LEVEL: "warn",
  DATABASE_URL: testDbUrl.toString(),
  VALKEY_URL: testValkeyUrl.toString(),
  CACHE_VALKEY_URL: testCacheValkeyUrl.toString(),
};
// globalSetup runs in this process, test files run in workers: set both.
Object.assign(process.env, testEnv);

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    env: testEnv,
    globalSetup: ["test/global-setup.ts"],
    // Integration tests share one database, so don't run files in parallel.
    fileParallelism: false,
  },
});
