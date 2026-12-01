import fs from 'node:fs/promises';
import path from 'node:path';
import type { DatabasePool } from './pool';
import { withTransaction } from './transaction';

export interface MigrationResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

const CREATE_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

/**
 * Runs pending SQL migrations in lexical order inside individual transactions.
 */
export async function runMigrations(
  pool: DatabasePool,
  migrationsDir: string
): Promise<MigrationResult> {
  await pool.query(CREATE_MIGRATIONS_TABLE_SQL);

  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const existing = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations'
  );
  const appliedVersions = new Set(existing.rows.map((row) => row.version));

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const filename of sqlFiles) {
    const version = filename.split('_')[0] ?? filename;
    if (appliedVersions.has(version)) {
      skipped.push(filename);
      continue;
    }

    const fullPath = path.join(migrationsDir, filename);
    const sql = await fs.readFile(fullPath, 'utf8');

    await withTransaction(pool, async (client) => {
      await client.query(sql);
      await client.query(
        'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)',
        [version, filename]
      );
    });

    applied.push(filename);
  }

  return { applied, skipped };
}
