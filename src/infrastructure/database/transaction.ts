import type { PoolClient } from 'pg';
import type { DatabasePool } from './pool';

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
