import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pool } from "./db.ts";
import { moduleLogger } from "./logger.ts";

const log = moduleLogger("migrate");

// Migrations live next to the module that owns them:
//   src/modules/<module>/db/migrations/001_create_x.sql
// Each file runs once, inside a transaction, and is recorded in public.schema_migrations.
// Files are never edited after they've run — to change something, add a new file.
const MODULES_DIR = join(import.meta.dirname, "..", "modules");

// Any constant works; it just has to be the same for every migrate process.
const MIGRATION_LOCK_ID = 727_001;

async function findMigrations(): Promise<{ id: string; path: string }[]> {
  const found: { id: string; path: string }[] = [];
  for (const mod of (await readdir(MODULES_DIR)).sort()) {
    const dir = join(MODULES_DIR, mod, "db", "migrations");
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files.filter((f) => f.endsWith(".sql")).sort()) {
      found.push({ id: `${mod}/${file}`, path: join(dir, file) });
    }
  }
  return found;
}

export async function migrate(): Promise<string[]> {
  const client = await pool.connect();
  try {
    // An advisory lock makes this safe even if two migrate processes start at once
    // (e.g. two deploys overlap): the second waits, then finds nothing left to do.
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ id: string }>("SELECT id FROM public.schema_migrations");
    const applied = new Set(rows.map((r) => r.id));

    const ran: string[] = [];
    for (const m of await findMigrations()) {
      if (applied.has(m.id)) continue;
      const sql = await readFile(m.path, "utf8");
      log.info({ migration: m.id }, "applying migration");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (id) VALUES ($1)", [m.id]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${m.id} failed: ${(err as Error).message}`, { cause: err });
      }
      ran.push(m.id);
    }
    return ran;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}

// Allow running directly: `npm run migrate` (dev) or `node dist/platform/migrate.js`.
if (import.meta.main) {
  try {
    const ran = await migrate();
    log.info({ count: ran.length, ran }, "migrations complete");
  } catch (err) {
    log.fatal({ err }, "migrations failed");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
