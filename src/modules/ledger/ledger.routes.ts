import type { DatabasePool } from '../../infrastructure/database/pool';
import type { Router } from '../../infrastructure/http/router';
import { sendJson } from '../../infrastructure/http/router';
import {
  paginationQuerySchema,
  type PaginationParams,
  uuidParamSchema
} from '../../shared/validation';
import type { ApiKeyLookup } from '../auth/api-key';
import { authenticateMerchant, requireScope } from '../auth/middleware';
import {
  getMerchantAccountBalance,
  listMerchantAccountEntries,
  listMerchantAccounts
} from './ledger.service';

/**
 * Registers merchant-scoped ledger account read endpoints.
 */
export function registerLedgerRoutes(
  router: Router,
  pool: Pick<DatabasePool, 'query'>,
  apiKeyLookup: ApiKeyLookup
): void {
  const authRead = [
    authenticateMerchant(apiKeyLookup),
    requireScope('accounts:read')
  ] as const;

  router.get(
    '/api/v1/accounts',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const query = ctx.query as unknown as PaginationParams;
      const result = await listMerchantAccounts(pool, merchantId, query);
      sendJson(ctx.res, 200, result);
    },
    {
      middlewares: [...authRead],
      schemas: { query: paginationQuerySchema }
    }
  );

  router.get(
    '/api/v1/accounts/:id/balance',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const accountId = ctx.params['id']!;
      const balance = await getMerchantAccountBalance(pool, merchantId, accountId);
      sendJson(ctx.res, 200, balance);
    },
    {
      middlewares: [...authRead],
      schemas: { params: uuidParamSchema }
    }
  );

  router.get(
    '/api/v1/accounts/:id/entries',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const accountId = ctx.params['id']!;
      const query = ctx.query as unknown as PaginationParams;
      const result = await listMerchantAccountEntries(pool, merchantId, accountId, query);
      sendJson(ctx.res, 200, result);
    },
    {
      middlewares: [...authRead],
      schemas: { params: uuidParamSchema, query: paginationQuerySchema }
    }
  );
}
