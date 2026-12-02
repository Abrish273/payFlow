import type { PoolClient } from 'pg';
import type { DatabasePool } from '../../infrastructure/database/pool';
import { NotFoundError, ValidationError } from '../../shared/errors';
import type { PaginatedResult, PaginationParams } from '../../shared/validation';
import {
  aggregateAccountTotals,
  findAccountByIdForMerchant,
  insertJournalWithPostings,
  listAccountsByMerchant,
  listEntriesByAccount,
  lockLedgerAccountsForUpdate,
  upsertLedgerAccount
} from './ledger.repository';
import type {
  AccountBalance,
  CurrencyCode,
  JournalPostingInput,
  LedgerAccountRecord,
  LedgerEntryRecord
} from './ledger.types';

export type {
  AccountBalance,
  CurrencyCode,
  JournalPostingInput,
  LedgerAccountRecord,
  LedgerAccountType,
  LedgerDirection,
  LedgerEntryRecord,
  LedgerOwnerType
} from './ledger.types';

/**
 * Ensures the system provider-clearing account exists for a currency and returns it.
 */
export async function ensureSystemClearingAccount(
  client: PoolClient,
  currency: CurrencyCode
): Promise<LedgerAccountRecord> {
  return upsertLedgerAccount(client, {
    merchantId: null,
    ownerType: 'SYSTEM',
    accountType: 'PROVIDER_CLEARING',
    currency,
    accountCode: `system:provider_clearing:${currency}`
  });
}

/**
 * Ensures a merchant's payable ledger account exists for a currency and returns it.
 */
export async function ensureMerchantPayableAccount(
  client: PoolClient,
  merchantId: string,
  currency: CurrencyCode
): Promise<LedgerAccountRecord> {
  return upsertLedgerAccount(client, {
    merchantId,
    ownerType: 'MERCHANT',
    accountType: 'MERCHANT_PAYABLE',
    currency,
    accountCode: `merchant:${merchantId}:payable:${currency}`
  });
}

/**
 * Validates and posts a balanced double-entry journal inside the caller's transaction.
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

  const accountCurrencyMap = await lockLedgerAccountsForUpdate(
    client,
    sortedAccountIds
  );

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

  return insertJournalWithPostings(client, input);
}

/**
 * Lists ledger accounts owned by a merchant.
 */
export async function listMerchantAccounts(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  pagination: PaginationParams
): Promise<PaginatedResult<LedgerAccountRecord>> {
  return listAccountsByMerchant(pool, merchantId, pagination);
}

/**
 * Computes derived balance from posted ledger entries for a merchant-owned account.
 */
export async function getMerchantAccountBalance(
  pool: Pick<DatabasePool, 'query'>,
  merchantId: string,
  accountId: string
): Promise<AccountBalance> {
  const acct = await findAccountByIdForMerchant(pool, merchantId, accountId);
  if (!acct) {
    throw new NotFoundError(`Account ${accountId} not found`);
  }

  const { debitsTotal, creditsTotal } = await aggregateAccountTotals(pool, accountId);
  const balance =
    acct.accountType === 'MERCHANT_PAYABLE'
      ? creditsTotal - debitsTotal
      : debitsTotal - creditsTotal;

  return {
    accountId: acct.id,
    accountCode: acct.accountCode,
    accountType: acct.accountType,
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
  const acct = await findAccountByIdForMerchant(pool, merchantId, accountId);
  if (!acct) {
    throw new NotFoundError(`Account ${accountId} not found`);
  }

  return listEntriesByAccount(pool, accountId, pagination);
}
