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
  type CreatePaymentBody,
  createPaymentBodySchema,
  createPaymentHeadersSchema
} from './payment.schemas';
import {
  cancelPayment,
  createPayment,
  getPaymentById,
  listPayments
} from './payment.service';

/**
 * Registers merchant-scoped payment lifecycle endpoints.
 */
export function registerPaymentRoutes(
  router: Router,
  pool: Pick<DatabasePool, 'connect' | 'query'>,
  apiKeyLookup: ApiKeyLookup
): void {
  const authWrite = [
    authenticateMerchant(apiKeyLookup),
    requireScope('payments:write')
  ] as const;

  const authRead = [
    authenticateMerchant(apiKeyLookup),
    requireScope('payments:read')
  ] as const;

  router.post(
    '/api/v1/payments',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const rawIdemKey = ctx.headers['idempotency-key'];
      const idempotencyKey = (
        Array.isArray(rawIdemKey) ? rawIdemKey[0] : rawIdemKey
      )!.trim();
      const body = ctx.body as CreatePaymentBody;

      const result = await createPayment(pool, {
        merchantId,
        actorId: ctx.auth!.subjectId,
        requestId: ctx.requestId,
        idempotencyKey,
        amount: body.amount,
        currency: body.currency,
        reference: body.reference
      });

      if (result.replayed) {
        ctx.res.setHeader('X-Idempotent-Replayed', 'true');
      }

      sendJson(ctx.res, result.statusCode, result.body);
    },
    {
      middlewares: [...authWrite],
      schemas: {
        headers: createPaymentHeadersSchema,
        body: createPaymentBodySchema
      }
    }
  );

  router.get(
    '/api/v1/payments',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const query = ctx.query as unknown as PaginationParams;
      const result = await listPayments(pool, merchantId, query);
      sendJson(ctx.res, 200, result);
    },
    {
      middlewares: [...authRead],
      schemas: { query: paginationQuerySchema }
    }
  );

  router.get(
    '/api/v1/payments/:id',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const paymentId = ctx.params['id']!;
      const payment = await getPaymentById(pool, merchantId, paymentId);
      sendJson(ctx.res, 200, payment);
    },
    {
      middlewares: [...authRead],
      schemas: { params: uuidParamSchema }
    }
  );

  router.post(
    '/api/v1/payments/:id/cancel',
    async (ctx) => {
      const merchantId = ctx.auth!.merchantId!;
      const paymentId = ctx.params['id']!;
      const payment = await cancelPayment(pool, {
        merchantId,
        actorId: ctx.auth!.subjectId,
        requestId: ctx.requestId,
        paymentId
      });
      sendJson(ctx.res, 200, payment);
    },
    {
      middlewares: [...authWrite],
      schemas: { params: uuidParamSchema }
    }
  );
}
