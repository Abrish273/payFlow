import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { ConflictError } from '../../shared/errors';
import {
  findIdempotencyRecordForUpdate,
  tryInsertIdempotencyClaim,
  updateIdempotencyCompleted
} from './idempotency.repository';

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        sorted[key] = canonicalize(val);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic SHA-256 hex fingerprint for a request payload.
 */
export function computeRequestFingerprint(payload: unknown): string {
  const canonicalJson = JSON.stringify(canonicalize(payload));
  return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export type IdempotencyClaimResult =
  | { readonly kind: 'claimed'; readonly recordId: string }
  | {
      readonly kind: 'replayed';
      readonly statusCode: number;
      readonly body: unknown;
      readonly resourceId: string | null;
    };

/**
 * Atomically claims an idempotency key inside an active transaction, or returns
 * the stored result if already completed with the same fingerprint.
 * Throws ConflictError (409) if the key was used with a different payload.
 */
export async function claimIdempotencyKey(
  client: PoolClient,
  input: {
    readonly merchantId: string;
    readonly operation: string;
    readonly idempotencyKey: string;
    readonly requestFingerprint: string;
  }
): Promise<IdempotencyClaimResult> {
  const insertedId = await tryInsertIdempotencyClaim(client, input);
  if (insertedId) {
    return { kind: 'claimed', recordId: insertedId };
  }

  const existing = await findIdempotencyRecordForUpdate(client, input);
  if (!existing) {
    // Concurrent claim rolled back; caller can retry or fail safely
    throw new ConflictError('Idempotency key contention; please retry');
  }

  if (existing.requestFingerprint !== input.requestFingerprint) {
    throw new ConflictError(
      'Idempotency-Key was already used with a different request payload'
    );
  }

  if (existing.status === 'COMPLETED' && existing.responseStatus !== null) {
    return {
      kind: 'replayed',
      statusCode: existing.responseStatus,
      body: existing.responseBody,
      resourceId: existing.resourceId
    };
  }

  throw new ConflictError('A request with this Idempotency-Key is currently in progress');
}

/**
 * Marks an idempotency record as COMPLETED and persists the response payload.
 */
export async function completeIdempotencyKey(
  client: PoolClient,
  input: {
    readonly id: string;
    readonly responseStatus: number;
    readonly responseBody: unknown;
    readonly resourceId: string;
  }
): Promise<void> {
  await updateIdempotencyCompleted(client, input);
}
