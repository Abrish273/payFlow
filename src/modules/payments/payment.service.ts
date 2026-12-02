import type { PoolClient } from 'pg';
import type { DatabasePool } from '../../infrastructure/database/pool';
import { withTransactionRetry } from '../../infrastructure/database/transaction';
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
import {
  findPaymentById,
  findPaymentForUpdate,
  insertPayment,
  listMerchantPayments,
  type PaymentRecord,
  type PaymentStatus,
  updatePaymentStatus
} from './payment.repository';
import { simulatePaymentProcessing } from './payment.simulator';

export type { PaymentRecord, PaymentStatus };

export interface CreatePaymentResult {
  readonly statusCode: number;
  readonly body: PaymentRecord;
  readonly replayed: boolean;
}

async function processCreatedPayment(
  client: PoolClient,
  input: {
    readonly payment: PaymentRecord;
    readonly merchantId: string;
    readonly actorId: string;
    readonly requestId: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly reference: string;
  }
): Promise<PaymentRecord> {
  const outcome = simulatePaymentProcessing(input.reference);

  if (outcome.action === 'DEFER') {
    await recordAuditLog(client, {
      actorType: 'merchant',
      actorId: input.actorId,
      merchantId: input.merchantId,
      action: 'PAYMENT_CREATED',
      targetType: 'payment',
      targetId: input.payment.id,
      requestId: input.requestId,
      metadata: {
        amount: input.amount,
        currency: input.currency,
        reference: input.reference,
        status: 'CREATED'
      }
    });
    return input.payment;
  }

  await updatePaymentStatus(client, {
    paymentId: input.payment.id,
    status: 'PROCESSING'
  });

  if (outcome.action === 'SUCCEED') {
    const succeeded = await updatePaymentStatus(client, {
      paymentId: input.payment.id,
      status: 'SUCCEEDED'
    });

    const txn = await insertTransaction(client, {
      paymentId: input.payment.id,
      merchantId: input.merchantId,
      operationType: 'PAYMENT_RECEIPT',
      reference: `txn_${input.payment.id}`,
      amount: input.amount,
      currency: input.currency,
      status: 'SUCCEEDED'
    });

    const clearingAccount = await ensureSystemClearingAccount(client, input.currency);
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
      targetId: input.payment.id,
      requestId: input.requestId,
      metadata: {
        amount: input.amount,
        currency: input.currency,
        transactionId: txn.id
      }
    });

    return { ...succeeded, transactionId: txn.id };
  }

  const failed = await updatePaymentStatus(client, {
    paymentId: input.payment.id,
    status: 'FAILED',
    failureCode: outcome.failureCode,
    failureMessage: outcome.failureMessage
  });

  const txn = await insertTransaction(client, {
    paymentId: input.payment.id,
    merchantId: input.merchantId,
    operationType: 'PAYMENT_RECEIPT',
    reference: `txn_${input.payment.id}`,
    amount: input.amount,
    currency: input.currency,
    status: 'FAILED'
  });

  await recordAuditLog(client, {
    actorType: 'merchant',
    actorId: input.actorId,
    merchantId: input.merchantId,
    action: 'PAYMENT_FAILED',
    targetType: 'payment',
    targetId: input.payment.id,
    requestId: input.requestId,
    metadata: {
      amount: input.amount,
      currency: input.currency,
      failureCode: outcome.failureCode,
      transactionId: txn.id
    }
  });

  return { ...failed, transactionId: txn.id };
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

    const created = await insertPayment(client, {
      merchantId: input.merchantId,
      amount: input.amount,
      currency: input.currency,
      reference: input.reference
    });

    const responseBody = await processCreatedPayment(client, {
      payment: created,
      merchantId: input.merchantId,
      actorId: input.actorId,
      requestId: input.requestId,
      amount: input.amount,
      currency: input.currency,
      reference: input.reference
    });

    await completeIdempotencyKey(client, {
      id: claim.recordId,
      responseStatus: 201,
      responseBody,
      resourceId: created.id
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
  return listMerchantPayments(pool, merchantId, pagination);
}

/**
 * Retrieves a single merchant-scoped payment by ID.
 */
export async function getPaymentById(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  paymentId: string
): Promise<PaymentRecord> {
  const payment = await findPaymentById(pool, merchantId, paymentId);
  if (!payment) {
    throw new NotFoundError(`Payment ${paymentId} not found`);
  }
  return payment;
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
    const existing = await findPaymentForUpdate(
      client,
      input.merchantId,
      input.paymentId
    );
    if (!existing) {
      throw new NotFoundError(`Payment ${input.paymentId} not found`);
    }

    if (existing.status !== 'CREATED') {
      throw new ConflictError(
        `Cannot cancel payment in status ${existing.status}`
      );
    }

    const cancelled = await updatePaymentStatus(client, {
      paymentId: input.paymentId,
      status: 'CANCELLED'
    });

    await recordAuditLog(client, {
      actorType: 'merchant',
      actorId: input.actorId,
      merchantId: input.merchantId,
      action: 'PAYMENT_CANCELLED',
      targetType: 'payment',
      targetId: input.paymentId,
      requestId: input.requestId
    });

    return cancelled;
  });
}
