import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { parsePgBigInt } from '../../infrastructure/database/transaction';
import type { PaginatedResult, PaginationParams } from '../../shared/validation';
import type { SqlQueryable } from '../merchants/merchant.repository';
import type {
  CurrencyCode,
  JournalPostingInput,
  LedgerAccountRecord,
  LedgerAccountType,
  LedgerDirection,
  LedgerEntryRecord,
  LedgerOwnerType
} from './ledger.types';

interface LedgerAccountRow {
  id: string;
  merchant_id: string | null;
  owner_type: LedgerOwnerType;
  account_type: LedgerAccountType;
  currency: CurrencyCode;
  account_code: string;
  created_at: Date;
}

function mapAccountRow(row: LedgerAccountRow): LedgerAccountRecord {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    ownerType: row.owner_type,
    accountType: row.account_type,
    currency: row.currency,
    accountCode: row.account_code,
    createdAt: row.created_at.toISOString()
  };
}

/**
 * Ensures a ledger account exists by unique account_code inside an active transaction.
 */
export async function upsertLedgerAccount(
  client: PoolClient,
  input: {
    readonly merchantId: string | null;
    readonly ownerType: LedgerOwnerType;
    readonly accountType: LedgerAccountType;
    readonly currency: CurrencyCode;
    readonly accountCode: string;
  }
): Promise<LedgerAccountRecord> {
  await client.query(
    `INSERT INTO ledger_accounts (id, merchant_id, owner_type, account_type, currency, account_code)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (account_code) DO NOTHING`,
    [
      crypto.randomUUID(),
      input.merchantId,
      input.ownerType,
      input.accountType,
      input.currency,
      input.accountCode
    ]
  );

  const res = await client.query<LedgerAccountRow>(
    `SELECT id, merchant_id, owner_type, account_type, currency, account_code, created_at
     FROM ledger_accounts
     WHERE account_code = $1`,
    [input.accountCode]
  );

  return mapAccountRow(res.rows[0]!);
}

/**
 * Locks target ledger accounts in deterministic ID order and returns their currency map.
 */
export async function lockLedgerAccountsForUpdate(
  client: PoolClient,
  sortedAccountIds: readonly string[]
): Promise<Map<string, CurrencyCode>> {
  const res = await client.query<{ id: string; currency: CurrencyCode }>(
    `SELECT id, currency
     FROM ledger_accounts
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC
     FOR UPDATE`,
    [sortedAccountIds]
  );

  const map = new Map<string, CurrencyCode>();
  for (const row of res.rows) {
    map.set(row.id, row.currency);
  }
  return map;
}

/**
 * Inserts a journal header and its immutable double-entry postings inside an active transaction.
 */
export async function insertJournalWithPostings(
  client: PoolClient,
  input: {
    readonly transactionId: string;
    readonly description: string;
    readonly postings: readonly JournalPostingInput[];
  }
): Promise<{ readonly journalEntryId: string }> {
  const journalEntryId = crypto.randomUUID();
  await client.query(
    `INSERT INTO journal_entries (id, transaction_id, description)
     VALUES ($1, $2, $3)`,
    [journalEntryId, input.transactionId, input.description]
  );

  for (const posting of input.postings) {
    await client.query(
      `INSERT INTO ledger_entries (id, journal_entry_id, account_id, amount, direction, currency)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        crypto.randomUUID(),
        journalEntryId,
        posting.accountId,
        posting.amount,
        posting.direction,
        posting.currency
      ]
    );
  }

  return { journalEntryId };
}

/**
 * Lists ledger accounts owned by a merchant with stable pagination.
 */
export async function listAccountsByMerchant(
  db: SqlQueryable,
  merchantId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<LedgerAccountRecord>> {
  const countRes = await db.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM ledger_accounts
     WHERE merchant_id = $1`,
    [merchantId]
  );

  const rowsRes = await db.query<LedgerAccountRow>(
    `SELECT id, merchant_id, owner_type, account_type, currency, account_code, created_at
     FROM ledger_accounts
     WHERE merchant_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2 OFFSET $3`,
    [merchantId, pagination.limit, pagination.offset]
  );

  return {
    data: rowsRes.rows.map(mapAccountRow),
    pagination: {
      limit: pagination.limit,
      offset: pagination.offset,
      total: parsePgBigInt(countRes.rows[0]?.total ?? '0')
    }
  };
}

/**
 * Finds a merchant-owned ledger account by ID.
 */
export async function findAccountByIdForMerchant(
  db: SqlQueryable,
  merchantId: string,
  accountId: string
): Promise<LedgerAccountRecord | null> {
  const res = await db.query<LedgerAccountRow>(
    `SELECT id, merchant_id, owner_type, account_type, currency, account_code, created_at
     FROM ledger_accounts
     WHERE id = $1 AND merchant_id = $2`,
    [accountId, merchantId]
  );
  const row = res.rows[0];
  return row ? mapAccountRow(row) : null;
}

/**
 * Aggregates debit and credit totals for a ledger account from posted entries.
 */
export async function aggregateAccountTotals(
  db: SqlQueryable,
  accountId: string
): Promise<{ readonly debitsTotal: number; readonly creditsTotal: number }> {
  const res = await db.query<{ debits_total: string; credits_total: string }>(
    `SELECT
       COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END), 0) AS debits_total,
       COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0) AS credits_total
     FROM ledger_entries
     WHERE account_id = $1`,
    [accountId]
  );

  return {
    debitsTotal: parsePgBigInt(res.rows[0]?.debits_total ?? '0'),
    creditsTotal: parsePgBigInt(res.rows[0]?.credits_total ?? '0')
  };
}

/**
 * Lists posted ledger entries for an account with stable pagination.
 */
export async function listEntriesByAccount(
  db: SqlQueryable,
  accountId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<LedgerEntryRecord>> {
  const countRes = await db.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM ledger_entries
     WHERE account_id = $1`,
    [accountId]
  );

  const rowsRes = await db.query<{
    id: string;
    journal_entry_id: string;
    account_id: string;
    amount: string;
    direction: LedgerDirection;
    currency: CurrencyCode;
    description: string;
    posted_at: Date;
    created_at: Date;
  }>(
    `SELECT
       le.id,
       le.journal_entry_id,
       le.account_id,
       le.amount,
       le.direction,
       le.currency,
       je.description,
       je.posted_at,
       le.created_at
     FROM ledger_entries le
     INNER JOIN journal_entries je ON je.id = le.journal_entry_id
     WHERE le.account_id = $1
     ORDER BY le.created_at DESC, le.id DESC
     LIMIT $2 OFFSET $3`,
    [accountId, pagination.limit, pagination.offset]
  );

  return {
    data: rowsRes.rows.map((row) => ({
      id: row.id,
      journalEntryId: row.journal_entry_id,
      accountId: row.account_id,
      amount: parsePgBigInt(row.amount),
      direction: row.direction,
      currency: row.currency,
      description: row.description,
      postedAt: row.posted_at.toISOString(),
      createdAt: row.created_at.toISOString()
    })),
    pagination: {
      limit: pagination.limit,
      offset: pagination.offset,
      total: parsePgBigInt(countRes.rows[0]?.total ?? '0')
    }
  };
}
