import crypto from 'node:crypto';
import type { PoolClient } from 'pg';

export interface IdempotencyRecordRow {
  readonly id: string;
  readonly requestFingerprint: string;
  readonly status: 'IN_PROGRESS' | 'COMPLETED';
  readonly responseStatus: number | null;
  readonly responseBody: unknown;
  readonly resourceId: string | null;
}

/**
 * Attempts to insert an IN_PROGRESS idempotency claim; returns the new ID if inserted, or null on conflict.
 */
export async function tryInsertIdempotencyClaim(
  client: PoolClient,
  input: {
    readonly merchantId: string;
    readonly operation: string;
    readonly idempotencyKey: string;
    readonly requestFingerprint: string;
  }
): Promise<string | null> {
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
  return inserted.rows[0]?.id ?? null;
}

/**
 * Locks and retrieves an existing idempotency record by merchant, operation, and key.
 */
export async function findIdempotencyRecordForUpdate(
  client: PoolClient,
  input: {
    readonly merchantId: string;
    readonly operation: string;
    readonly idempotencyKey: string;
  }
): Promise<IdempotencyRecordRow | null> {
  const res = await client.query<{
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

  const row = res.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    requestFingerprint: row.request_fingerprint,
    status: row.status,
    responseStatus: row.response_status,
    responseBody: row.response_body,
    resourceId: row.resource_id
  };
}

/**
 * Marks an idempotency record as COMPLETED and persists the serialized response.
 */
export async function updateIdempotencyCompleted(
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
