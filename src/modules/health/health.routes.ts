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
  router.get('/health/live', async (ctx) => {
    sendJson(ctx.res, 200, {
      status: 'alive',
      service: 'payflow-payment-engine',
      version: '0.1.0',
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
