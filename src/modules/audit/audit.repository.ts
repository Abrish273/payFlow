import crypto from 'node:crypto';
import type { PoolClient } from 'pg';

export interface AuditLogInput {
  readonly actorType: 'merchant' | 'admin' | 'system';
  readonly actorId: string;
  readonly merchantId?: string | null;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly requestId: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Appends an immutable audit log record inside the caller's transaction.
 */
export async function recordAuditLog(
  client: PoolClient,
  input: AuditLogInput
): Promise<string> {
  const id = crypto.randomUUID();
  await client.query(
    `INSERT INTO audit_logs (
       id, actor_type, actor_id, merchant_id, action, target_type, target_id, request_id, metadata
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [
      id,
      input.actorType,
      input.actorId,
      input.merchantId ?? null,
      input.action,
      input.targetType,
      input.targetId,
      input.requestId,
      JSON.stringify(input.metadata ?? {})
    ]
  );
  return id;
}
