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
