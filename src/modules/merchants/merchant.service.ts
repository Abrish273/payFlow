import crypto from 'node:crypto';
import type { DatabasePool } from '../../infrastructure/database/pool';
import { withTransaction } from '../../infrastructure/database/transaction';
import { NotFoundError } from '../../shared/errors';
import { recordAuditLog } from '../audit/audit.repository';
import { hashApiKey } from '../auth/api-key';
import { ensureMerchantPayableAccount } from '../ledger/ledger.service';
import {
  findMerchantById,
  insertApiKey,
  insertMerchant,
  type MerchantRecord,
  type MerchantStatus,
  revokeApiKey,
  updateMerchantStatus
} from './merchant.repository';

export const DEFAULT_MERCHANT_SCOPES = [
  'payments:write',
  'payments:read',
  'transactions:read',
  'accounts:read'
] as const;

const ALPHANUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function randomAlphanumeric(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ALPHANUM[bytes[i]! % ALPHANUM.length]!;
  }
  return out;
}

/**
 * Generates a formatted merchant API key and its SHA-256 hash.
 */
export function generateMerchantApiKey(env: 'live' | 'test' = 'test'): {
  rawKey: string;
  keyPrefix: string;
  keyHashHex: string;
} {
  const keyPrefix = `pf_${env}_${randomAlphanumeric(8)}`;
  const secret = randomAlphanumeric(32);
  const rawKey = `${keyPrefix}_${secret}`;
  return {
    rawKey,
    keyPrefix,
    keyHashHex: hashApiKey(rawKey)
  };
}

export interface ProvisionedMerchant {
  readonly merchant: MerchantRecord;
  readonly apiKeyId: string;
  readonly rawKey: string;
  readonly keyPrefix: string;
  readonly payableAccountId: string;
}

/**
 * Atomically provisions a merchant, an initial API key, an ETB payable ledger account,
 * and an audit log entry.
 */
export async function provisionMerchant(
  pool: Pick<DatabasePool, 'connect'>,
  input: {
    readonly name: string;
    readonly scopes?: readonly string[];
    readonly env?: 'live' | 'test';
    readonly actorId?: string;
    readonly requestId?: string;
  }
): Promise<ProvisionedMerchant> {
  const scopes = input.scopes ?? DEFAULT_MERCHANT_SCOPES;
  const generated = generateMerchantApiKey(input.env ?? 'test');

  return withTransaction(pool, async (client) => {
    const merchantId = crypto.randomUUID();
    const apiKeyId = crypto.randomUUID();

    const merchant = await insertMerchant(client, {
      id: merchantId,
      name: input.name,
      status: 'ACTIVE'
    });

    await insertApiKey(client, {
      id: apiKeyId,
      merchantId,
      keyPrefix: generated.keyPrefix,
      keyHashHex: generated.keyHashHex,
      scopes
    });

    const payableAccount = await ensureMerchantPayableAccount(
      client,
      merchantId,
      'ETB'
    );

    await recordAuditLog(client, {
      actorType: 'admin',
      actorId: input.actorId ?? 'cli-provisioner',
      merchantId,
      action: 'MERCHANT_PROVISIONED',
      targetType: 'merchant',
      targetId: merchantId,
      requestId: input.requestId ?? crypto.randomUUID(),
      metadata: {
        keyPrefix: generated.keyPrefix,
        scopes: [...scopes],
        payableAccountId: payableAccount.id
      }
    });

    return {
      merchant,
      apiKeyId,
      rawKey: generated.rawKey,
      keyPrefix: generated.keyPrefix,
      payableAccountId: payableAccount.id
    };
  });
}

/**
 * Revokes an active merchant API key and records an audit log entry.
 */
export async function revokeMerchantApiKey(
  pool: Pick<DatabasePool, 'connect'>,
  input: {
    readonly merchantId: string;
    readonly keyId: string;
    readonly actorId: string;
    readonly requestId?: string;
  }
): Promise<void> {
  return withTransaction(pool, async (client) => {
    const merchant = await findMerchantById(client, input.merchantId);
    if (!merchant) {
      throw new NotFoundError(`Merchant ${input.merchantId} not found`);
    }

    const revoked = await revokeApiKey(client, input.keyId);
    if (!revoked) {
      throw new NotFoundError(`Active API key ${input.keyId} not found`);
    }

    await recordAuditLog(client, {
      actorType: 'admin',
      actorId: input.actorId,
      merchantId: input.merchantId,
      action: 'API_KEY_REVOKED',
      targetType: 'api_key',
      targetId: input.keyId,
      requestId: input.requestId ?? crypto.randomUUID()
    });
  });
}

/**
 * Transitions a merchant's status (ACTIVE <-> SUSPENDED) with transactional audit logging.
 */
export async function setMerchantStatus(
  pool: Pick<DatabasePool, 'connect'>,
  input: {
    readonly merchantId: string;
    readonly status: MerchantStatus;
    readonly actorId: string;
    readonly requestId?: string;
  }
): Promise<MerchantRecord> {
  return withTransaction(pool, async (client) => {
    const updated = await updateMerchantStatus(
      client,
      input.merchantId,
      input.status
    );
    if (!updated) {
      throw new NotFoundError(`Merchant ${input.merchantId} not found`);
    }

    await recordAuditLog(client, {
      actorType: 'admin',
      actorId: input.actorId,
      merchantId: input.merchantId,
      action:
        input.status === 'SUSPENDED'
          ? 'MERCHANT_SUSPENDED'
          : 'MERCHANT_ACTIVATED',
      targetType: 'merchant',
      targetId: input.merchantId,
      requestId: input.requestId ?? crypto.randomUUID(),
      metadata: { status: input.status }
    });

    return updated;
  });
}
