import { createApp } from '../app';
import { loadConfig } from '../config/env';
import { createDatabasePool } from '../infrastructure/database/pool';
import type { ManagedHttpServer } from '../infrastructure/http/http-server';
import { createHttpServer } from '../infrastructure/http/http-server';
import { createLogger } from '../infrastructure/logging/logger';

export interface RunningApplication {
  readonly server: ManagedHttpServer;
  readonly address: { host: string; port: number };
  shutdown(): Promise<void>;
}

/**
 * Boots the PayFlow application: validates config, verifies DB connectivity,
 * mounts routes, starts the HTTP server, and registers graceful shutdown handlers.
 */
export async function bootstrap(): Promise<RunningApplication> {
  const config = loadConfig();
  const logger = createLogger({ level: config.logLevel });

  const pool = createDatabasePool({
    connectionString: config.databaseUrl,
    max: config.dbPoolMax,
    idleTimeoutMillis: config.dbIdleTimeoutMs,
    connectionTimeoutMillis: config.dbConnectionTimeoutMs,
    statementTimeoutMillis: config.dbStatementTimeoutMs
  });

  try {
    await pool.checkConnectivity();
    logger.info('database_connected');
  } catch (err) {
    logger.error('database_startup_check_failed', { error: err });
    await pool.close();
    throw err;
  }

  const router = await createApp({ config, pool });

  const server = createHttpServer({
    router,
    logger,
    host: config.host,
    port: config.port,
    requestTimeoutMs: config.requestTimeoutMs,
    shutdownTimeoutMs: config.shutdownTimeoutMs,
    bodyLimitBytes: config.bodyLimitBytes,
    onShutdown: async () => {
      await pool.close();
      logger.info('database_pool_closed');
    }
  });

  const address = await server.start();
  logger.info('http_server_started', {
    host: address.host,
    port: address.port,
    nodeEnv: config.nodeEnv
  });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('shutdown_initiated');
    await server.close();
    logger.info('shutdown_complete');
  };

  return { server, address, shutdown };
}
