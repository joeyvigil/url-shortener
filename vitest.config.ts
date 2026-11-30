import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Integration tests share one Postgres/Valkey, so don't run files in parallel.
    fileParallelism: false,
  },
});
