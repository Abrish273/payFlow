import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DatabasePool } from '../../infrastructure/database/pool';
import { parsePgBigInt } from '../../infrastructure/database/transaction';
import { NotFoundError } from '../../shared/errors';
import type { PaginatedResult, PaginationParams } from '../../shared/validation';
import type { CurrencyCode } from '../ledger/ledger.service';

export type TransactionOperationType = 'PAYMENT_RECEIPT';
export type TransactionStatus = 'SUCCEEDED' | 'FAILED';

export interface TransactionRecord {
  readonly id: string;
  readonly paymentId: string;
  readonly merchantId: string;
  readonly operationType: TransactionOperationType;
  readonly reference: string;
  readonly amount: number;
  readonly currency: CurrencyCode;
  readonly status: TransactionStatus;
  readonly createdAt: string;
}

function mapTransactionRow(row: {
  id: string;
  payment_id: string;
  merchant_id: string;
  operation_type: TransactionOperationType;
  reference: string;
  amount: string;
  currency: CurrencyCode;
  status: TransactionStatus;
  created_at: Date;
}): TransactionRecord {
  return {
    id: row.id,
    paymentId: row.payment_id,
    merchantId: row.merchant_id,
    operationType: row.operation_type,
    reference: row.reference,
    amount: parsePgBigInt(row.amount),
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at.toISOString()
  };
}

/**
 * Inserts an immutable financial transaction record inside the caller's transaction.
 */
export async function insertTransaction(
  client: PoolClient,
  input: {
    readonly paymentId: string;
    readonly merchantId: string;
    readonly operationType: TransactionOperationType;
    readonly reference: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly status: TransactionStatus;
  }
): Promise<TransactionRecord> {
  const id = crypto.randomUUID();
  const res = await client.query<{
    id: string;
    payment_id: string;
    merchant_id: string;
    operation_type: TransactionOperationType;
    reference: string;
    amount: string;
    currency: CurrencyCode;
    status: TransactionStatus;
    created_at: Date;
  }>(
    `INSERT INTO transactions (
       id, payment_id, merchant_id, operation_type, reference, amount, currency, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, payment_id, merchant_id, operation_type, reference, amount, currency, status, created_at`,
    [
      id,
      input.paymentId,
      input.merchantId,
      input.operationType,
      input.reference,
      input.amount,
      input.currency,
      input.status
    ]
  );
  return mapTransactionRow(res.rows[0]!);
}

/**
 * Lists transactions for a merchant with stable pagination.
 */
export async function listMerchantTransactions(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<TransactionRecord>> {
  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM transactions
     WHERE merchant_id = $1`,
    [merchantId]
  );

  const rowsRes = await pool.query<{
    id: string;
    payment_id: string;
    merchant_id: string;
    operation_type: TransactionOperationType;
    reference: string;
    amount: string;
    currency: CurrencyCode;
    status: TransactionStatus;
    created_at: Date;
  }>(
    `SELECT id, payment_id, merchant_id, operation_type, reference, amount, currency, status, created_at
     FROM transactions
     WHERE merchant_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2 OFFSET $3`,
    [merchantId, pagination.limit, pagination.offset]
  );

  return {
    data: rowsRes.rows.map(mapTransactionRow),
    pagination: {
      limit: pagination.limit,
      offset: pagination.offset,
      total: parsePgBigInt(countRes.rows[0]?.total ?? '0')
    }
  };
}

/**
 * Fetches a single merchant-scoped transaction by ID.
 */
export async function getMerchantTransactionById(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  transactionId: string
): Promise<TransactionRecord> {
  const res = await pool.query<{
    id: string;
    payment_id: string;
    merchant_id: string;
    operation_type: TransactionOperationType;
    reference: string;
    amount: string;
    currency: CurrencyCode;
    status: TransactionStatus;
    created_at: Date;
  }>(
    `SELECT id, payment_id, merchant_id, operation_type, reference, amount, currency, status, created_at
     FROM transactions
     WHERE id = $1 AND merchant_id = $2`,
    [transactionId, merchantId]
  );

  const row = res.rows[0];
  if (!row) {
    throw new NotFoundError(`Transaction ${transactionId} not found`);
  }
  return mapTransactionRow(row);
}
