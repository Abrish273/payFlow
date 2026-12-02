import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DatabasePool } from '../../infrastructure/database/pool';
import { parsePgBigInt } from '../../infrastructure/database/transaction';
import { NotFoundError, ValidationError } from '../../shared/errors';
import type { PaginatedResult, PaginationParams } from '../../shared/validation';

export type LedgerOwnerType = 'SYSTEM' | 'MERCHANT';
export type LedgerAccountType = 'PROVIDER_CLEARING' | 'MERCHANT_PAYABLE';
export type LedgerDirection = 'DEBIT' | 'CREDIT';
export type CurrencyCode = 'ETB';

export interface LedgerAccountRecord {
  readonly id: string;
  readonly merchantId: string | null;
  readonly ownerType: LedgerOwnerType;
  readonly accountType: LedgerAccountType;
  readonly currency: CurrencyCode;
  readonly accountCode: string;
  readonly createdAt: string;
}

export interface LedgerEntryRecord {
  readonly id: string;
  readonly journalEntryId: string;
  readonly accountId: string;
  readonly amount: number;
  readonly direction: LedgerDirection;
  readonly currency: CurrencyCode;
  readonly description: string;
  readonly postedAt: string;
  readonly createdAt: string;
}

export interface AccountBalance {
  readonly accountId: string;
  readonly accountCode: string;
  readonly accountType: LedgerAccountType;
  readonly currency: CurrencyCode;
  readonly debitsTotal: number;
  readonly creditsTotal: number;
  readonly balance: number;
}

export interface JournalPostingInput {
  readonly accountId: string;
  readonly direction: LedgerDirection;
  readonly amount: number;
  readonly currency: CurrencyCode;
}

function mapAccountRow(row: {
  id: string;
  merchant_id: string | null;
  owner_type: LedgerOwnerType;
  account_type: LedgerAccountType;
  currency: CurrencyCode;
  account_code: string;
  created_at: Date;
}): LedgerAccountRecord {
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
 * Ensures the system provider-clearing account exists for a currency and returns it.
 */
export async function ensureSystemClearingAccount(
  client: PoolClient,
  currency: CurrencyCode
): Promise<LedgerAccountRecord> {
  const accountCode = `system:provider_clearing:${currency}`;
  await client.query(
    `INSERT INTO ledger_accounts (id, merchant_id, owner_type, account_type, currency, account_code)
     VALUES ($1, NULL, 'SYSTEM', 'PROVIDER_CLEARING', $2, $3)
     ON CONFLICT (account_code) DO NOTHING`,
    [crypto.randomUUID(), currency, accountCode]
  );

  const res = await client.query<{
    id: string;
    merchant_id: string | null;
    owner_type: LedgerOwnerType;
    account_type: LedgerAccountType;
    currency: CurrencyCode;
    account_code: string;
    created_at: Date;
  }>(
    `SELECT id, merchant_id, owner_type, account_type, currency, account_code, created_at
     FROM ledger_accounts
     WHERE account_code = $1`,
    [accountCode]
  );

  return mapAccountRow(res.rows[0]!);
}

/**
 * Ensures a merchant's payable ledger account exists for a currency and returns it.
 */
export async function ensureMerchantPayableAccount(
  client: PoolClient,
  merchantId: string,
  currency: CurrencyCode
): Promise<LedgerAccountRecord> {
  const accountCode = `merchant:${merchantId}:payable:${currency}`;
  await client.query(
    `INSERT INTO ledger_accounts (id, merchant_id, owner_type, account_type, currency, account_code)
     VALUES ($1, $2, 'MERCHANT', 'MERCHANT_PAYABLE', $3, $4)
     ON CONFLICT (account_code) DO NOTHING`,
    [crypto.randomUUID(), merchantId, currency, accountCode]
  );

  const res = await client.query<{
    id: string;
    merchant_id: string | null;
    owner_type: LedgerOwnerType;
    account_type: LedgerAccountType;
    currency: CurrencyCode;
    account_code: string;
    created_at: Date;
  }>(
    `SELECT id, merchant_id, owner_type, account_type, currency, account_code, created_at
     FROM ledger_accounts
     WHERE account_code = $1`,
    [accountCode]
  );

  return mapAccountRow(res.rows[0]!);
}

/**
 * Posts a balanced double-entry journal inside the caller's transaction.
 * Locks target accounts in deterministic ID order to prevent deadlocks.
 */
export async function postJournal(
  client: PoolClient,
  input: {
    readonly transactionId: string;
    readonly description: string;
    readonly postings: readonly JournalPostingInput[];
  }
): Promise<{ readonly journalEntryId: string }> {
  if (input.postings.length < 2) {
    throw new ValidationError('A journal must contain at least two postings');
  }

  const totalsByCurrency = new Map<CurrencyCode, { debit: number; credit: number }>();
  for (const posting of input.postings) {
    if (!Number.isSafeInteger(posting.amount) || posting.amount <= 0) {
      throw new ValidationError('Ledger posting amount must be a positive safe integer');
    }
    const totals = totalsByCurrency.get(posting.currency) ?? { debit: 0, credit: 0 };
    if (posting.direction === 'DEBIT') {
      totals.debit += posting.amount;
    } else {
      totals.credit += posting.amount;
    }
    totalsByCurrency.set(posting.currency, totals);
  }

  for (const [currency, totals] of totalsByCurrency.entries()) {
    if (totals.debit <= 0 || totals.debit !== totals.credit) {
      throw new ValidationError(
        `Unbalanced journal for currency ${currency}: debits=${totals.debit}, credits=${totals.credit}`
      );
    }
  }

  const sortedAccountIds = Array.from(
    new Set(input.postings.map((p) => p.accountId))
  ).sort();

  const accountsRes = await client.query<{ id: string; currency: string }>(
    `SELECT id, currency
     FROM ledger_accounts
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC
     FOR UPDATE`,
    [sortedAccountIds]
  );

  const accountCurrencyMap = new Map<string, string>();
  for (const row of accountsRes.rows) {
    accountCurrencyMap.set(row.id, row.currency);
  }

  for (const posting of input.postings) {
    const acctCurrency = accountCurrencyMap.get(posting.accountId);
    if (!acctCurrency) {
      throw new NotFoundError(`Ledger account ${posting.accountId} not found`);
    }
    if (acctCurrency !== posting.currency) {
      throw new ValidationError(
        `Currency mismatch for account ${posting.accountId}: expected ${acctCurrency}, got ${posting.currency}`
      );
    }
  }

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
 * Lists ledger accounts owned by a merchant.
 */
export async function listMerchantAccounts(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<LedgerAccountRecord>> {
  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM ledger_accounts
     WHERE merchant_id = $1`,
    [merchantId]
  );

  const rowsRes = await pool.query<{
    id: string;
    merchant_id: string | null;
    owner_type: LedgerOwnerType;
    account_type: LedgerAccountType;
    currency: CurrencyCode;
    account_code: string;
    created_at: Date;
  }>(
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
 * Computes derived balance from posted ledger entries for a merchant-owned account.
 */
export async function getMerchantAccountBalance(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  accountId: string
): Promise<AccountBalance> {
  const acctRes = await pool.query<{
    id: string;
    account_code: string;
    account_type: LedgerAccountType;
    currency: CurrencyCode;
  }>(
    `SELECT id, account_code, account_type, currency
     FROM ledger_accounts
     WHERE id = $1 AND merchant_id = $2`,
    [accountId, merchantId]
  );

  const acct = acctRes.rows[0];
  if (!acct) {
    throw new NotFoundError(`Account ${accountId} not found`);
  }

  const aggRes = await pool.query<{
    debits_total: string;
    credits_total: string;
  }>(
    `SELECT
       COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END), 0) AS debits_total,
       COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0) AS credits_total
     FROM ledger_entries
     WHERE account_id = $1`,
    [accountId]
  );

  const debitsTotal = parsePgBigInt(aggRes.rows[0]?.debits_total ?? '0');
  const creditsTotal = parsePgBigInt(aggRes.rows[0]?.credits_total ?? '0');
  const balance =
    acct.account_type === 'MERCHANT_PAYABLE'
      ? creditsTotal - debitsTotal
      : debitsTotal - creditsTotal;

  return {
    accountId: acct.id,
    accountCode: acct.account_code,
    accountType: acct.account_type,
    currency: acct.currency,
    debitsTotal,
    creditsTotal,
    balance
  };
}

/**
 * Lists posted ledger entries for a merchant-owned account with stable pagination.
 */
export async function listMerchantAccountEntries(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  accountId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<LedgerEntryRecord>> {
  const acctRes = await pool.query<{ id: string }>(
    `SELECT id
     FROM ledger_accounts
     WHERE id = $1 AND merchant_id = $2`,
    [accountId, merchantId]
  );
  if (acctRes.rows.length === 0) {
    throw new NotFoundError(`Account ${accountId} not found`);
  }

  const countRes = await pool.query<{ total: string }>(
    `SELECT COUNT(*) AS total
     FROM ledger_entries
     WHERE account_id = $1`,
    [accountId]
  );

  const rowsRes = await pool.query<{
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
