// All SQL for the links module. Parameterized queries only ($1, $2...).
import { query } from "../../../platform/db.ts";

export type LinkRow = { code: string; url: string; createdAt: Date };

const COLUMNS = `code, url, created_at AS "createdAt"`;

/**
 * Insert a link, or return null if the code is already taken.
 *
 * ON CONFLICT DO NOTHING lets the UNIQUE constraint decide atomically. The
 * alternative, "SELECT to check, then INSERT", has a race: two web replicas could
 * both see a code as free and both insert it.
 */
export async function insertLink(code: string, url: string): Promise<LinkRow | null> {
  const { rows } = await query<LinkRow>(
    `INSERT INTO links.links (code, url) VALUES ($1, $2)
     ON CONFLICT (code) DO NOTHING
     RETURNING ${COLUMNS}`,
    [code, url],
  );
  return rows[0] ?? null;
}

export async function findByCode(code: string): Promise<LinkRow | null> {
  const { rows } = await query<LinkRow>(`SELECT ${COLUMNS} FROM links.links WHERE code = $1`, [
    code,
  ]);
  return rows[0] ?? null;
}
