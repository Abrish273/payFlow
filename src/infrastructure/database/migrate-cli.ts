import path from 'node:path';
import { loadConfig } from '../../config/env';
import { createLogger } from '../logging/logger';
import { runMigrations } from './migrator';
import { createDatabasePool } from './pool';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel });
  const pool = createDatabasePool({
    connectionString: config.migrationDatabaseUrl,
    max: 2,
    idleTimeoutMillis: config.dbIdleTimeoutMs,
    connectionTimeoutMillis: config.dbConnectionTimeoutMs,
    statementTimeoutMillis: config.dbStatementTimeoutMs
  });

  try {
    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    const result = await runMigrations(pool, migrationsDir);
    logger.info('migrations_complete', {
      applied: result.applied,
      skippedCount: result.skipped.length
    });
  } finally {
    await pool.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      message: 'migration_failed',
      error: err instanceof Error ? err.message : 'Unknown error'
    })}\n`
  );
  process.exit(1);
});
