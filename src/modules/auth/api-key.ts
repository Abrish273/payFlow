import crypto from 'node:crypto';
import { UnauthorizedError } from '../../shared/errors';

export interface MerchantApiKeyRecord {
  readonly keyId: string;
  readonly merchantId: string;
  readonly keyHashHex: string;
  readonly scopes: readonly string[];
  readonly active: boolean;
}

export type ApiKeyLookup = (
  keyPrefix: string
) => Promise<MerchantApiKeyRecord | null>;

const API_KEY_FORMAT_RE = /^(pf_(?:live|test)_[A-Za-z0-9]{8})_[A-Za-z0-9]{24,}$/;

/**
 * Computes a SHA-256 hex digest of a raw merchant API key.
 */
export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

/**
 * Extracts the lookup prefix from a formatted merchant API key.
 */
export function parseApiKeyPrefix(rawKey: string): string {
  const match = API_KEY_FORMAT_RE.exec(rawKey);
  if (!match || !match[1]) {
    throw new UnauthorizedError('Invalid API key format');
  }
  return match[1];
}

/**
 * Verifies a raw merchant API key against a stored record using constant-time comparison.
 */
export async function verifyMerchantApiKey(
  rawKey: string,
  lookup: ApiKeyLookup
): Promise<MerchantApiKeyRecord> {
  const prefix = parseApiKeyPrefix(rawKey);
  const record = await lookup(prefix);

  if (!record || !record.active) {
    throw new UnauthorizedError('Invalid or inactive API key');
  }

  const candidateHash = Buffer.from(hashApiKey(rawKey), 'hex');
  const storedHash = Buffer.from(record.keyHashHex, 'hex');

  if (
    candidateHash.length !== storedHash.length ||
    !crypto.timingSafeEqual(candidateHash, storedHash)
  ) {
    throw new UnauthorizedError('Invalid or inactive API key');
  }

  return record;
}
