import path from 'node:path';
import type { AppConfig } from './config/env';
import type { DatabasePool } from './infrastructure/database/pool';
import { registerDocsRoutes } from './infrastructure/http/docs';
import { createRateLimiter } from './infrastructure/http/rate-limiter';
import { Router } from './infrastructure/http/router';
import { rateLimitMiddleware } from './modules/auth/middleware';
import { registerHealthRoutes } from './modules/health/health.routes';
import { registerLedgerRoutes } from './modules/ledger/ledger.routes';
import { createPgApiKeyLookup } from './modules/merchants/merchant.repository';
import { registerPaymentRoutes } from './modules/payments/payment.routes';
import { registerTransactionRoutes } from './modules/transactions/transaction.routes';

export interface CreateAppDependencies {
  readonly config: AppConfig;
  readonly pool: Pick<DatabasePool, 'checkReadiness'> &
    Partial<Pick<DatabasePool, 'query' | 'connect'>>;
  readonly openApiYamlPath?: string;
}

/**
 * Composes the HTTP router, global middleware, health endpoints, v1 API routes, and optional Swagger docs.
 */
export async function createApp(deps: CreateAppDependencies): Promise<Router> {
  const router = new Router();

  const limiter = createRateLimiter({
    windowMs: deps.config.rateLimitWindowMs,
    maxRequests: deps.config.rateLimitMaxRequests
  });
  router.use(rateLimitMiddleware(limiter));

  registerHealthRoutes(router, deps.pool);

  if (deps.pool.query && deps.pool.connect) {
    const dbPool = deps.pool as Pick<DatabasePool, 'query' | 'connect'>;
    const apiKeyLookup = createPgApiKeyLookup(dbPool);
    registerPaymentRoutes(router, dbPool, apiKeyLookup);
    registerTransactionRoutes(router, dbPool, apiKeyLookup);
    registerLedgerRoutes(router, dbPool, apiKeyLookup);
  }

  if (deps.config.docsEnabled) {
    const yamlPath =
      deps.openApiYamlPath ?? path.resolve(process.cwd(), 'docs/openapi.yaml');
    await registerDocsRoutes(router, yamlPath);
  }

  return router;
}
