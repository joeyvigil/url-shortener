import { z } from "zod";

// All configuration comes from environment variables, validated once at startup.
// If anything is missing or malformed the process crashes immediately with a clear
// message — far better than failing on the first request an hour later.
const ConfigSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // Public origin used to build short URLs (the load balancer, not this process).
  BASE_URL: z.url().transform((u) => u.replace(/\/+$/, "")),

  DATABASE_URL: z.string().startsWith("postgres"),
  // Each process opens up to this many connections. Total = replicas × DB_POOL_MAX,
  // and must stay under Postgres's max_connections (default 100).
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  VALKEY_URL: z.string().startsWith("redis"),
});

export type Config = z.infer<typeof ConfigSchema>;

export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const config: Config = parseConfig(process.env);
