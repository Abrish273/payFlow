import { getServiceMetadata } from '../../config/metadata';
import type { DatabasePool } from '../../infrastructure/database/pool';
import type { Router } from '../../infrastructure/http/router';
import { sendJson } from '../../infrastructure/http/router';
import { ServiceUnavailableError } from '../../shared/errors';

/**
 * Registers process liveness and database readiness endpoints.
 */
export function registerHealthRoutes(
  router: Router,
  pool: Pick<DatabasePool, 'checkReadiness'>
): void {
  const metadata = getServiceMetadata();

  router.get('/health/live', (ctx) => {
    sendJson(ctx.res, 200, {
      status: 'alive',
      service: metadata.name,
      version: metadata.version,
      timestamp: new Date().toISOString()
    });
  });

  router.get('/health/ready', async (ctx) => {
    const dbReady = await pool.checkReadiness();
    if (!dbReady) {
      throw new ServiceUnavailableError('Database is unavailable');
    }

    sendJson(ctx.res, 200, {
      status: 'ready',
      checks: {
        database: 'up'
      },
      timestamp: new Date().toISOString()
    });
  });
}
