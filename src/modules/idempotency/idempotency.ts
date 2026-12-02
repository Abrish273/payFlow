import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { ConflictError } from '../../shared/errors';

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
  const recordId = crypto.randomUUID();

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO idempotency_keys (
       id, merchant_id, operation, idempotency_key, request_fingerprint, status
     ) VALUES ($1, $2, $3, $4, $5, 'IN_PROGRESS')
     ON CONFLICT (merchant_id, operation, idempotency_key) DO NOTHING
     RETURNING id`,
    [
      recordId,
      input.merchantId,
      input.operation,
      input.idempotencyKey,
      input.requestFingerprint
    ]
  );

  if (inserted.rows.length > 0) {
    return { kind: 'claimed', recordId: inserted.rows[0]!.id };
  }

  const existingRes = await client.query<{
    id: string;
    request_fingerprint: string;
    status: 'IN_PROGRESS' | 'COMPLETED';
    response_status: number | null;
    response_body: unknown;
    resource_id: string | null;
  }>(
    `SELECT id, request_fingerprint, status, response_status, response_body, resource_id
     FROM idempotency_keys
     WHERE merchant_id = $1 AND operation = $2 AND idempotency_key = $3
     FOR UPDATE`,
    [input.merchantId, input.operation, input.idempotencyKey]
  );

  const existing = existingRes.rows[0];
  if (!existing) {
    // Concurrent claim rolled back; caller can retry or fail safely
    throw new ConflictError('Idempotency key contention; please retry');
  }

  if (existing.request_fingerprint !== input.requestFingerprint) {
    throw new ConflictError(
      'Idempotency-Key was already used with a different request payload'
    );
  }

  if (existing.status === 'COMPLETED' && existing.response_status !== null) {
    return {
      kind: 'replayed',
      statusCode: existing.response_status,
      body: existing.response_body,
      resourceId: existing.resource_id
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
  await client.query(
    `UPDATE idempotency_keys
     SET status = 'COMPLETED',
         response_status = $2,
         response_body = $3::jsonb,
         resource_id = $4,
         updated_at = NOW()
     WHERE id = $1`,
    [input.id, input.responseStatus, JSON.stringify(input.responseBody), input.resourceId]
  );
}
