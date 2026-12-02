import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { parsePgBigInt } from '../../infrastructure/database/transaction';
import type { PaginatedResult, PaginationParams } from '../../shared/validation';
import type { CurrencyCode } from '../ledger/ledger.types';
import type { SqlQueryable } from '../merchants/merchant.repository';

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
  transaction_id?: string | null;
  created_at: Date;
  updated_at: Date;
}

const PAYMENT_COLUMNS = `id, merchant_id, amount, currency, reference, status, failure_code, failure_message, created_at, updated_at`;

export function mapPaymentRow(
  row: PaymentRow,
  transactionId?: string | null
): PaymentRecord {
  const resolvedTxId =
    transactionId !== undefined ? transactionId : row.transaction_id;

  return {
    id: row.id,
    merchantId: row.merchant_id,
    amount: parsePgBigInt(row.amount),
    currency: row.currency,
    reference: row.reference,
    status: row.status,
    failureCode: row.failure_code,
    failureMessage: row.failure_message,
    ...(resolvedTxId !== undefined ? { transactionId: resolvedTxId } : {}),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

/**
 * Inserts a new payment in CREATED state inside an active transaction.
 */
export async function insertPayment(
  client: PoolClient,
  input: {
    readonly merchantId: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly reference: string;
  }
): Promise<PaymentRecord> {
  const paymentId = crypto.randomUUID();
  const res = await client.query<PaymentRow>(
    `INSERT INTO payments (id, merchant_id, amount, currency, reference, status)
     VALUES ($1, $2, $3, $4, $5, 'CREATED')
     RETURNING ${PAYMENT_COLUMNS}`,
    [paymentId, input.merchantId, input.amount, input.currency, input.reference]
  );
  return mapPaymentRow(res.rows[0]!, null);
}

/**
 * Transitions a payment's status inside an active transaction.
 */
export async function updatePaymentStatus(
  client: PoolClient,
  input: {
    readonly paymentId: string;
    readonly status: Exclude<PaymentStatus, 'CREATED'>;
    readonly failureCode?: string | null;
    readonly failureMessage?: string | null;
  }
): Promise<PaymentRecord> {
  const res = await client.query<PaymentRow>(
    `UPDATE payments
     SET status = $2,
         failure_code = COALESCE($3, failure_code),
         failure_message = COALESCE($4, failure_message),
         updated_at = NOW()
     WHERE id = $1
     RETURNING ${PAYMENT_COLUMNS}`,
    [
      input.paymentId,
      input.status,
      input.failureCode ?? null,
      input.failureMessage ?? null
    ]
  );
  return mapPaymentRow(res.rows[0]!);
}

/**
 * Locks and retrieves a merchant-scoped payment row for update inside an active transaction.
 */
export async function findPaymentForUpdate(
  client: PoolClient,
  merchantId: string,
  paymentId: string
): Promise<PaymentRecord | null> {
  const res = await client.query<PaymentRow>(
    `SELECT ${PAYMENT_COLUMNS}
     FROM payments
     WHERE id = $1 AND merchant_id = $2
     FOR UPDATE`,
    [paymentId, merchantId]
  );
  const row = res.rows[0];
  return row ? mapPaymentRow(row) : null;
}

/**
 * Retrieves a single merchant-scoped payment by ID, including its latest transaction ID if present.
 */
export async function findPaymentById(
  db: SqlQueryable,
  merchantId: string,
  paymentId: string
): Promise<PaymentRecord | null> {
  const res = await db.query<PaymentRow>(
    `SELECT p.id, p.merchant_id, p.amount, p.currency, p.reference, p.status,
            p.failure_code, p.failure_message, tx.id AS transaction_id,
            p.created_at, p.updated_at
     FROM payments p
     LEFT JOIN LATERAL (
       SELECT t.id
       FROM transactions t
       WHERE t.payment_id = p.id
       ORDER BY t.created_at DESC
       LIMIT 1
     ) tx ON true
     WHERE p.id = $1 AND p.merchant_id = $2`,
    [paymentId, merchantId]
  );
  const row = res.rows[0];
  return row ? mapPaymentRow(row) : null;
}

/**
 * Lists payments for a merchant with stable pagination.
 */
export async function listMerchantPayments(
  db: SqlQueryable,
  merchantId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<PaymentRecord>> {
  const countRes = await db.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM payments
     WHERE merchant_id = $1`,
    [merchantId]
  );

  const rowsRes = await db.query<PaymentRow>(
    `SELECT p.id, p.merchant_id, p.amount, p.currency, p.reference, p.status,
            p.failure_code, p.failure_message, tx.id AS transaction_id,
            p.created_at, p.updated_at
     FROM payments p
     LEFT JOIN LATERAL (
       SELECT t.id
       FROM transactions t
       WHERE t.payment_id = p.id
       ORDER BY t.created_at DESC
       LIMIT 1
     ) tx ON true
     WHERE p.merchant_id = $1
     ORDER BY p.created_at DESC, p.id DESC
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
