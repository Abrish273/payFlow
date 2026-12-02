import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { DatabasePool } from '../../infrastructure/database/pool';
import type { ApiKeyLookup, MerchantApiKeyRecord } from '../auth/api-key';

export type MerchantStatus = 'ACTIVE' | 'SUSPENDED';

export interface MerchantRecord {
  readonly id: string;
  readonly name: string;
  readonly status: MerchantStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SqlQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: readonly unknown[]
  ): Promise<QueryResult<T>>;
}

/**
 * Inserts a new merchant row inside an active transaction.
 */
export async function insertMerchant(
  client: PoolClient,
  input: { id: string; name: string; status: MerchantStatus }
): Promise<MerchantRecord> {
  const res = await client.query<{
    id: string;
    name: string;
    status: MerchantStatus;
    created_at: Date;
    updated_at: Date;
  }>(
    `INSERT INTO merchants (id, name, status)
     VALUES ($1, $2, $3)
     RETURNING id, name, status, created_at, updated_at`,
    [input.id, input.name, input.status]
  );
  const row = res.rows[0]!;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

/**
 * Fetches a merchant by ID.
 */
export async function findMerchantById(
  db: SqlQueryable,
  merchantId: string
): Promise<MerchantRecord | null> {
  const res = await db.query<{
    id: string;
    name: string;
    status: MerchantStatus;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, name, status, created_at, updated_at
     FROM merchants
     WHERE id = $1`,
    [merchantId]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

/**
 * Inserts a hashed merchant API key inside an active transaction.
 */
export async function insertApiKey(
  client: PoolClient,
  input: {
    id: string;
    merchantId: string;
    keyPrefix: string;
    keyHashHex: string;
    scopes: readonly string[];
  }
): Promise<void> {
  await client.query(
    `INSERT INTO api_keys (id, merchant_id, key_prefix, key_hash_hex, scopes)
     VALUES ($1, $2, $3, $4, $5)`,
    [input.id, input.merchantId, input.keyPrefix, input.keyHashHex, [...input.scopes]]
  );
}

/**
 * Updates a merchant's status inside an active transaction.
 */
export async function updateMerchantStatus(
  client: PoolClient,
  merchantId: string,
  status: MerchantStatus
): Promise<MerchantRecord | null> {
  const res = await client.query<{
    id: string;
    name: string;
    status: MerchantStatus;
    created_at: Date;
    updated_at: Date;
  }>(
    `UPDATE merchants
     SET status = $2, updated_at = NOW()
     WHERE id = $1
     RETURNING id, name, status, created_at, updated_at`,
    [merchantId, status]
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

/**
 * Revokes an API key by setting revoked_at.
 */
export async function revokeApiKey(
  client: PoolClient,
  keyId: string
): Promise<boolean> {
  const res = await client.query(
    `UPDATE api_keys
     SET revoked_at = NOW()
     WHERE id = $1 AND revoked_at IS NULL`,
    [keyId]
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Creates a PostgreSQL-backed ApiKeyLookup function for authenticateMerchant middleware.
 */
export function createPgApiKeyLookup(
  db: Pick<DatabasePool, 'query'>
): ApiKeyLookup {
  return async (keyPrefix: string): Promise<MerchantApiKeyRecord | null> => {
    const res = await db.query<{
      id: string;
      merchant_id: string;
      key_hash_hex: string;
      scopes: string[];
      revoked_at: Date | null;
      merchant_status: MerchantStatus;
    }>(
      `SELECT ak.id, ak.merchant_id, ak.key_hash_hex, ak.scopes, ak.revoked_at, m.status AS merchant_status
       FROM api_keys ak
       INNER JOIN merchants m ON m.id = ak.merchant_id
       WHERE ak.key_prefix = $1`,
      [keyPrefix]
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      keyId: row.id,
      merchantId: row.merchant_id,
      keyHashHex: row.key_hash_hex,
      scopes: row.scopes,
      active: row.revoked_at === null && row.merchant_status === 'ACTIVE'
    };
  };
}
