// Runs once before all tests: make sure the test database exists and is migrated.
import pg from "pg";

export default async function setup() {
  const testUrl = new URL(process.env.DATABASE_URL as string);
  const dbName = testUrl.pathname.slice(1);
  if (!dbName.endsWith("_test")) throw new Error(`Refusing to use non-test database ${dbName}`);

  // CREATE DATABASE can't run inside the database itself, so connect to `postgres`.
  const adminUrl = new URL(testUrl);
  adminUrl.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  try {
    await admin.connect();
  } catch (err) {
    throw new Error("Can't reach Postgres for tests — did you run `npm run db:up`?", {
      cause: err,
    });
  }
  const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
  // Identifiers can't be parameterized; dbName comes from our own config, not user input.
  if (!rowCount) await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  // Imported lazily so the platform's config sees the test env set in vitest.config.ts.
  const { migrate } = await import("../src/platform/migrate.ts");
  const { pool } = await import("../src/platform/db.ts");
  const { closeValkey } = await import("../src/platform/valkey.ts");
  await migrate();
  await pool.end();
  await closeValkey();
}
