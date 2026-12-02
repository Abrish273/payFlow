import crypto from 'node:crypto';
import type { DatabasePool } from '../../infrastructure/database/pool';
import {
  parsePgBigInt,
  withTransactionRetry
} from '../../infrastructure/database/transaction';
import { ConflictError, NotFoundError } from '../../shared/errors';
import type { PaginatedResult, PaginationParams } from '../../shared/validation';
import { recordAuditLog } from '../audit/audit.repository';
import {
  claimIdempotencyKey,
  completeIdempotencyKey,
  computeRequestFingerprint
} from '../idempotency/idempotency';
import {
  type CurrencyCode,
  ensureMerchantPayableAccount,
  ensureSystemClearingAccount,
  postJournal
} from '../ledger/ledger.service';
import { insertTransaction } from '../transactions/transaction.repository';
import { simulatePaymentProcessing } from './payment.simulator';

export type PaymentStatus =
  | 'CREATED'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED';

export interface PaymentRecord {
  readonly id: string;
  readonly merchantId: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly reference: string;
  readonly status: PaymentStatus;
  readonly failureCode: string | null;
  readonly failureMessage: string | null;
  readonly transactionId?: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface PaymentRow {
  id: string;
  merchant_id: string;
  amount: string;
  currency: CurrencyCode;
  reference: string;
  status: PaymentStatus;
  failure_code: string | null;
  failure_message: string | null;
  created_at: Date;
  updated_at: Date;
}

function mapPaymentRow(
  row: PaymentRow,
  transactionId?: string | null
): PaymentRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    amount: parsePgBigInt(row.amount),
    currency: row.currency,
    reference: row.reference,
    status: row.status,
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    ...(transactionId !== undefined ? { transactionId } : {}),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

export interface CreatePaymentResult {
  readonly statusCode: number;
  readonly body: PaymentRecord;
  readonly replayed: boolean;
}

/**
 * Creates and deterministically processes a merchant payment with atomic idempotency,
 * transaction recording, double-entry ledger posting on success, and audit logging.
 */
export async function createPayment(
  pool: Pick<DatabasePool, 'connect'>,
  input: {
    readonly merchantId: string;
    readonly actorId: string;
    readonly requestId: string;
    readonly idempotencyKey: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly reference: string;
  }
): Promise<CreatePaymentResult> {
  const fingerprint = computeRequestFingerprint({
    amount: input.amount,
    currency: input.currency,
    reference: input.reference
  });

  return withTransactionRetry(pool, async (client) => {
    const claim = await claimIdempotencyKey(client, {
      merchantId: input.merchantId,
      operation: 'CREATE_PAYMENT',
      idempotencyKey: input.idempotencyKey,
      requestFingerprint: fingerprint
    });

    if (claim.kind === 'replayed') {
      return {
        statusCode: claim.statusCode,
        body: claim.body as PaymentRecord,
        replayed: true
      };
    }

    const paymentId = crypto.randomUUID();
    const insertRes = await client.query<PaymentRow>(
      `INSERT INTO payments (id, merchant_id, amount, currency, reference, status)
       VALUES ($1, $2, $3, $4, $5, 'CREATED')
       RETURNING id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at`,
      [paymentId, input.merchantId, input.amount, input.currency, input.reference]
    );
    let paymentRow = insertRes.rows[0]!;
    let transactionId: string | null = null;

    const outcome = simulatePaymentProcessing(input.reference);

    if (outcome.action === 'DEFER') {
      await recordAuditLog(client, {
        actorType: 'merchant',
        actorId: input.actorId,
        merchantId: input.merchantId,
        action: 'PAYMENT_CREATED',
        targetType: 'payment',
        targetId: paymentId,
        requestId: input.requestId,
        metadata: {
          amount: input.amount,
          currency: input.currency,
          reference: input.reference,
          status: 'CREATED'
        }
      });
    } else {
      await client.query(
        `UPDATE payments SET status = 'PROCESSING', updated_at = NOW() WHERE id = $1`,
        [paymentId]
      );

      if (outcome.action === 'SUCCEED') {
        const updateRes = await client.query<PaymentRow>(
          `UPDATE payments
           SET status = 'SUCCEEDED', updated_at = NOW()
           WHERE id = $1
           RETURNING id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at`,
          [paymentId]
        );
        paymentRow = updateRes.rows[0]!;

        const txn = await insertTransaction(client, {
          paymentId,
          merchantId: input.merchantId,
          operationType: 'PAYMENT_RECEIPT',
          reference: `txn_${paymentId}`,
          amount: input.amount,
          currency: input.currency,
          status: 'SUCCEEDED'
        });
        transactionId = txn.id;

        const clearingAccount = await ensureSystemClearingAccount(
          client,
          input.currency
        );
        const payableAccount = await ensureMerchantPayableAccount(
          client,
          input.merchantId,
          input.currency
        );

        await postJournal(client, {
          transactionId: txn.id,
          description: `Payment receipt for ${input.reference}`,
          postings: [
            {
              accountId: clearingAccount.id,
              direction: 'DEBIT',
              amount: input.amount,
              currency: input.currency
            },
            {
              accountId: payableAccount.id,
              direction: 'CREDIT',
              amount: input.amount,
              currency: input.currency
            }
          ]
        });

        await recordAuditLog(client, {
          actorType: 'merchant',
          actorId: input.actorId,
          merchantId: input.merchantId,
          action: 'PAYMENT_SUCCEEDED',
          targetType: 'payment',
          targetId: paymentId,
          requestId: input.requestId,
          metadata: {
            amount: input.amount,
            currency: input.currency,
            transactionId: txn.id
          }
        });
      } else {
        const updateRes = await client.query<PaymentRow>(
          `UPDATE payments
           SET status = 'FAILED', failure_code = $2, failure_message = $3, updated_at = NOW()
           WHERE id = $1
           RETURNING id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at`,
          [paymentId, outcome.failureCode, outcome.failureMessage]
        );
        paymentRow = updateRes.rows[0]!;

        const txn = await insertTransaction(client, {
          paymentId,
          merchantId: input.merchantId,
          operationType: 'PAYMENT_RECEIPT',
          reference: `txn_${paymentId}`,
          amount: input.amount,
          currency: input.currency,
          status: 'FAILED'
        });
        transactionId = txn.id;

        await recordAuditLog(client, {
          actorType: 'merchant',
          actorId: input.actorId,
          merchantId: input.merchantId,
          action: 'PAYMENT_FAILED',
          targetType: 'payment',
          targetId: paymentId,
          requestId: input.requestId,
          metadata: {
            amount: input.amount,
            currency: input.currency,
            failureCode: outcome.failureCode,
            transactionId: txn.id
          }
        });
      }
    }

    const responseBody = mapPaymentRow(paymentRow, transactionId);

    await completeIdempotencyKey(client, {
      id: claim.recordId,
      responseStatus: 201,
      responseBody,
      resourceId: paymentId
    });

    return {
      statusCode: 201,
      body: responseBody,
      replayed: false
    };
  });
}

/**
 * Lists payments for a merchant with stable pagination.
 */
export async function listPayments(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<PaymentRecord>> {
  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM payments
     WHERE merchant_id = $1`,
    [merchantId]
  );

  const rowsRes = await pool.query<PaymentRow>(
    `SELECT id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at
     FROM payments
     WHERE merchant_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2 OFFSET $3`,
    [merchantId, pagination.limit, pagination.offset]
  );

  return {
    data: rowsRes.rows.map((row) => mapPaymentRow(row)),
    pagination: {
      limit: pagination.limit,
      offset: pagination.offset,
      total: parsePgBigInt(countRes.rows[0]?.total ?? '0')
    }
  };
}

/**
 * Retrieves a single merchant-scoped payment by ID.
 */
export async function getPaymentById(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  paymentId: string
): Promise<PaymentRecord> {
  const res = await pool.query<PaymentRow>(
    `SELECT id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at
     FROM payments
     WHERE id = $1 AND merchant_id = $2`,
    [paymentId, merchantId]
  );

  const row = res.rows[0];
  if (!row) {
    throw new NotFoundError(`Payment ${paymentId} not found`);
  }

  return mapPaymentRow(row);
}

/**
 * Cancels a payment if and only if it is in CREATED state.
 */
export async function cancelPayment(
  pool: Pick<DatabasePool, 'connect'>,
  input: {
    readonly merchantId: string;
    readonly actorId: string;
    readonly requestId: string;
    readonly paymentId: string;
  }
): Promise<PaymentRecord> {
  return withTransactionRetry(pool, async (client) => {
    const existingRes = await client.query<PaymentRow>(
      `SELECT id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at
       FROM payments
       WHERE id = $1 AND merchant_id = $2
       FOR UPDATE`,
      [input.paymentId, input.merchantId]
    );

    const existing = existingRes.rows[0];
    if (!existing) {
      throw new NotFoundError(`Payment ${input.paymentId} not found`);
    }

    if (existing.status !== 'CREATED') {
      throw new ConflictError(
        `Cannot cancel payment in status ${existing.status}`
      );
    }

    const updatedRes = await client.query<PaymentRow>(
      `UPDATE payments
       SET status = 'CANCELLED', updated_at = NOW()
       WHERE id = $1
       RETURNING id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at`,
      [input.paymentId]
    );

    await recordAuditLog(client, {
      actorType: 'merchant',
      actorId: input.actorId,
      merchantId: input.merchantId,
      action: 'PAYMENT_CANCELLED',
      targetType: 'payment',
      targetId: input.paymentId,
      requestId: input.requestId
    });

    return mapPaymentRow(updatedRes.rows[0]!);
  });
}
