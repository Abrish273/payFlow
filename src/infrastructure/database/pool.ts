import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';

export interface DatabasePoolConfig {
  readonly connectionString: string;
  readonly max: number;
  readonly idleTimeoutMillis: number;
  readonly connectionTimeoutMillis: number;
  readonly statementTimeoutMillis: number;
}

export interface DatabasePool {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[]
  ): Promise<QueryResult<T>>;
  connect(): Promise<PoolClient>;
  checkConnectivity(): Promise<void>;
  checkReadiness(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * Creates a PostgreSQL connection pool with explicit pool limits and timeouts.
 */
export function createDatabasePool(config: DatabasePoolConfig): DatabasePool {
  const pool = new Pool({
    connectionString: config.connectionString,
    max: config.max,
    idleTimeoutMillis: config.idleTimeoutMillis,
    connectionTimeoutMillis: config.connectionTimeoutMillis,
    statement_timeout: config.statementTimeoutMillis
  });

  return {
    query: <T extends QueryResultRow = QueryResultRow>(
      text: string,
      params?: readonly unknown[]
    ) => pool.query<T>(text, params as unknown[] | undefined),

    connect: () => pool.connect(),

    checkConnectivity: async () => {
      await pool.query('SELECT 1');
    },

    checkReadiness: async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },

    close: async () => {
      await pool.end();
    }
  };
}
