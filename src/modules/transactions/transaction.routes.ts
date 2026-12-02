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
  getMerchantTransactionById,
  listMerchantTransactions
} from './transaction.repository';

/**
 * Registers merchant-scoped transaction read endpoints.
 */
export function registerTransactionRoutes(
  router: Router,
  pool: Pick<DatabasePool, 'query'>,
  apiKeyLookup: ApiKeyLookup
): void {
  const authRead = [
    authenticateMerchant(apiKeyLookup),
    requireScope('transactions:read')
  ] as const;

  router.get(
    '/api/v1/transactions',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const query = ctx.query as unknown as PaginationParams;
      const result = await listMerchantTransactions(pool, merchantId, query);
      sendJson(ctx.res, 200, result);
    },
    {
      middlewares: [...authRead],
      schemas: { query: paginationQuerySchema }
    }
  );

  router.get(
    '/api/v1/transactions/:id',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const transactionId = ctx.params['id']!;
      const txn = await getMerchantTransactionById(pool, merchantId, transactionId);
      sendJson(ctx.res, 200, txn);
    },
    {
      middlewares: [...authRead],
      schemas: { params: uuidParamSchema }
    }
  );
}
