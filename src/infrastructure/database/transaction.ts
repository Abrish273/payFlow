import type { PoolClient } from 'pg';
import type { DatabasePool } from './pool';

const RETRYABLE_PG_CODES = new Set(['40001', '40P01']);

/**
 * Executes a callback inside a PostgreSQL transaction.
 * Automatically commits on success, rolls back on error, and releases the client.
 */
export async function withTransaction<T>(
  pool: Pick<DatabasePool, 'connect'>,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve original error if rollback fails
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Executes a transactional callback with bounded retries on PostgreSQL
 * serialization failures (40001) and deadlocks (40P01).
 */
export async function withTransactionRetry<T>(
  pool: Pick<DatabasePool, 'connect'>,
  fn: (client: PoolClient) => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await withTransaction(pool, fn);
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (!RETRYABLE_PG_CODES.has(code) || attempt >= maxAttempts) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 10));
    }
  }
}

/**
 * Parses a PostgreSQL BIGINT/INT8 string or number into a safe JavaScript integer.
 */
export function parsePgBigInt(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`PostgreSQL integer out of safe JS range: ${String(value)}`);
  }
  return parsed;
}
