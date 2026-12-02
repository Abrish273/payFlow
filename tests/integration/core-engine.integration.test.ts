import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { loadConfig } from '../../src/config/env';
import { runMigrations } from '../../src/infrastructure/database/migrator';
import { createDatabasePool, type DatabasePool } from '../../src/infrastructure/database/pool';
import { withTransaction } from '../../src/infrastructure/database/transaction';
import { createHttpServer, type ManagedHttpServer } from '../../src/infrastructure/http/http-server';
import { createLogger } from '../../src/infrastructure/logging/logger';
import { provisionMerchant } from '../../src/modules/merchants/merchant.service';

const silentLogger = createLogger({ level: 'error', write: () => undefined });

describe('PayFlow v1.0.0 Core Payment Engine Integration', () => {
  let pool: DatabasePool;
  let server: ManagedHttpServer;
  let baseUrl: string;

  let merchantAKey: string;
  let merchantAId: string;
  let merchantAAccountId: string;
  let merchantBKey: string;
  let limitedScopeKey: string;

  beforeAll(async () => {
    const baseConfig = loadConfig();
    const dbUrl =
      process.env.TEST_DATABASE_URL ?? baseConfig.databaseUrl;

    pool = createDatabasePool({
      connectionString: dbUrl,
      max: 10,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 3000,
      statementTimeoutMillis: 5000
    });

    await runMigrations(pool, path.resolve(process.cwd(), 'migrations'));

    const config = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3000',
      DATABASE_URL: dbUrl,
      JWT_SECRET: 'integration-test-jwt-secret-at-least-32-chars',
      REQUEST_TIMEOUT_MS: '5000',
      DOCS_ENABLED: 'true',
      RATE_LIMIT_MAX_REQUESTS: '1000'
    });

    const router = await createApp({
      config,
      pool,
      openApiYamlPath: path.resolve(process.cwd(), 'docs/openapi.yaml')
    });

    server = createHttpServer({
      router,
      logger: silentLogger,
      host: '127.0.0.1',
      port: 0,
      requestTimeoutMs: config.requestTimeoutMs,
      shutdownTimeoutMs: 2000,
      bodyLimitBytes: config.bodyLimitBytes,
      onShutdown: async () => {
        await pool.close();
      }
    });

    const addr = await server.start();
    baseUrl = `http://${addr.host}:${addr.port}`;

    const merchantA = await provisionMerchant(pool, { name: 'Merchant A' });
    merchantAKey = merchantA.rawKey;
    merchantAId = merchantA.merchant.id;
    merchantAAccountId = merchantA.payableAccountId;

    const merchantB = await provisionMerchant(pool, { name: 'Merchant B' });
    merchantBKey = merchantB.rawKey;

    const limited = await provisionMerchant(pool, {
      name: 'Read-Only Merchant',
      scopes: ['payments:read']
    });
    limitedScopeKey = limited.rawKey;
  });

  afterAll(async () => {
    if (server) {
      await server.close();
    } else if (pool) {
      await pool.close();
    }
  });

  it('processes parallel identical requests into one payment, one transaction, and one balanced journal', async () => {
    const idemKey = `idem-parallel-${crypto.randomUUID()}`;
    const payload = { amount: 100000, currency: 'ETB', reference: 'order-parallel-1' };

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${baseUrl}/api/v1/payments`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': merchantAKey,
            'idempotency-key': idemKey
          },
          body: JSON.stringify(payload)
        })
      )
    );

    const bodies = await Promise.all(
      responses.map(async (res) => {
        expect(res.status).toBe(201);
        return (await res.json()) as {
          id: string;
          status: string;
          amount: number;
          transactionId: string;
        };
      })
    );

    const uniqueIds = new Set(bodies.map((b) => b.id));
    expect(uniqueIds.size).toBe(1);
    const payment = bodies[0]!;
    expect(payment.status).toBe('SUCCEEDED');
    expect(payment.amount).toBe(100000);

    const txCount = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM transactions WHERE payment_id = $1`,
      [payment.id]
    );
    expect(Number(txCount.rows[0]?.count)).toBe(1);

    const balRes = await fetch(
      `${baseUrl}/api/v1/accounts/${merchantAAccountId}/balance`,
      { headers: { 'x-api-key': merchantAKey } }
    );
    expect(balRes.status).toBe(200);
    const bal = (await balRes.json()) as {
      balance: number;
      creditsTotal: number;
      debitsTotal: number;
    };
    expect(bal.creditsTotal).toBe(100000);
    expect(bal.debitsTotal).toBe(0);
    expect(bal.balance).toBe(100000);
  });

  it('returns 409 Conflict when reusing an Idempotency-Key with a different payload', async () => {
    const idemKey = `idem-conflict-${crypto.randomUUID()}`;

    const first = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': merchantAKey,
        'idempotency-key': idemKey
      },
      body: JSON.stringify({ amount: 5000, currency: 'ETB', reference: 'order-c1' })
    });
    expect(first.status).toBe(201);

    const second = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': merchantAKey,
        'idempotency-key': idemKey
      },
      body: JSON.stringify({ amount: 6000, currency: 'ETB', reference: 'order-c1' })
    });
    expect(second.status).toBe(409);
    const errBody = (await second.json()) as { error: { code: string } };
    expect(errBody.error.code).toBe('CONFLICT');
  });

  it('records failed payment without posting a receipt journal or changing balance', async () => {
    const beforeBalRes = await fetch(
      `${baseUrl}/api/v1/accounts/${merchantAAccountId}/balance`,
      { headers: { 'x-api-key': merchantAKey } }
    );
    const beforeBal = (await beforeBalRes.json()) as { balance: number };

    const res = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': merchantAKey,
        'idempotency-key': `idem-fail-${crypto.randomUUID()}`
      },
      body: JSON.stringify({ amount: 2500, currency: 'ETB', reference: 'FAIL_order-1' })
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      id: string;
      status: string;
      failureCode: string;
      transactionId: string;
    };
    expect(body.status).toBe('FAILED');
    expect(body.failureCode).toBe('SIMULATED_DECLINE');

    const journalCount = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM journal_entries WHERE transaction_id = $1`,
      [body.transactionId]
    );
    expect(Number(journalCount.rows[0]?.count)).toBe(0);

    const afterBalRes = await fetch(
      `${baseUrl}/api/v1/accounts/${merchantAAccountId}/balance`,
      { headers: { 'x-api-key': merchantAKey } }
    );
    const afterBal = (await afterBalRes.json()) as { balance: number };
    expect(afterBal.balance).toBe(beforeBal.balance);
  });

  it('supports cancellation in CREATED state and denies invalid state transitions', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': merchantAKey,
        'idempotency-key': `idem-defer-${crypto.randomUUID()}`
      },
      body: JSON.stringify({ amount: 3000, currency: 'ETB', reference: 'DEFER_order-1' })
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string; status: string };
    expect(created.status).toBe('CREATED');

    const cancelRes = await fetch(`${baseUrl}/api/v1/payments/${created.id}/cancel`, {
      method: 'POST',
      headers: { 'x-api-key': merchantAKey }
    });
    expect(cancelRes.status).toBe(200);
    const cancelled = (await cancelRes.json()) as { status: string };
    expect(cancelled.status).toBe('CANCELLED');

    const secondCancel = await fetch(`${baseUrl}/api/v1/payments/${created.id}/cancel`, {
      method: 'POST',
      headers: { 'x-api-key': merchantAKey }
    });
    expect(secondCancel.status).toBe(409);
  });

  it('enforces tenant isolation, scope checks, and input validation', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': merchantAKey,
        'idempotency-key': `idem-iso-${crypto.randomUUID()}`
      },
      body: JSON.stringify({ amount: 1200, currency: 'ETB', reference: 'iso-order-1' })
    });
    const payment = (await createRes.json()) as { id: string; transactionId: string };

    // Cross-merchant access denied (404)
    const crossPayment = await fetch(`${baseUrl}/api/v1/payments/${payment.id}`, {
      headers: { 'x-api-key': merchantBKey }
    });
    expect(crossPayment.status).toBe(404);

    const crossTxn = await fetch(`${baseUrl}/api/v1/transactions/${payment.transactionId}`, {
      headers: { 'x-api-key': merchantBKey }
    });
    expect(crossTxn.status).toBe(404);

    const crossBal = await fetch(
      `${baseUrl}/api/v1/accounts/${merchantAAccountId}/balance`,
      { headers: { 'x-api-key': merchantBKey } }
    );
    expect(crossBal.status).toBe(404);

    // Insufficient scope denied (403)
    const forbiddenWrite = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': limitedScopeKey,
        'idempotency-key': `idem-scope-${crypto.randomUUID()}`
      },
      body: JSON.stringify({ amount: 100, currency: 'ETB', reference: 'scope-test' })
    });
    expect(forbiddenWrite.status).toBe(403);

    // String amount rejected due to convert: false (400)
    const stringAmount = await fetch(`${baseUrl}/api/v1/payments`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': merchantAKey,
        'idempotency-key': `idem-val-${crypto.randomUUID()}`
      },
      body: JSON.stringify({ amount: '100', currency: 'ETB', reference: 'val-test' })
    });
    expect(stringAmount.status).toBe(400);

    // Read endpoints work with pagination
    const listPaymentsRes = await fetch(`${baseUrl}/api/v1/payments?limit=5&offset=0`, {
      headers: { 'x-api-key': merchantAKey }
    });
    expect(listPaymentsRes.status).toBe(200);
    const listPayments = (await listPaymentsRes.json()) as {
      data: Array<{ merchantId: string }>;
      pagination: { total: number };
    };
    expect(listPayments.data.length).toBeGreaterThan(0);
    expect(listPayments.data.every((p) => p.merchantId === merchantAId)).toBe(true);

    const entriesRes = await fetch(
      `${baseUrl}/api/v1/accounts/${merchantAAccountId}/entries?limit=10&offset=0`,
      { headers: { 'x-api-key': merchantAKey } }
    );
    expect(entriesRes.status).toBe(200);
  });

  it('rejects unbalanced journals and prevents mutation of posted ledger records at DB level', async () => {
    const paymentId = crypto.randomUUID();
    const txnId = crypto.randomUUID();
    const journalId = crypto.randomUUID();

    // Unbalanced journal must fail at commit via deferred constraint trigger
    await expect(
      withTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO payments (id, merchant_id, amount, currency, reference, status)
           VALUES ($1, $2, 500, 'ETB', 'unbalanced-test', 'SUCCEEDED')`,
          [paymentId, merchantAId]
        );
        await client.query(
          `INSERT INTO transactions (id, payment_id, merchant_id, operation_type, reference, amount, currency, status)
           VALUES ($1, $2, $3, 'PAYMENT_RECEIPT', $4, 500, 'ETB', 'SUCCEEDED')`,
          [txnId, paymentId, merchantAId, `txn_${paymentId}`]
        );
        await client.query(
          `INSERT INTO journal_entries (id, transaction_id, description)
           VALUES ($1, $2, 'Unbalanced test')`,
          [journalId, txnId]
        );
        await client.query(
          `INSERT INTO ledger_entries (id, journal_entry_id, account_id, amount, direction, currency)
           VALUES ($1, $2, $3, 500, 'CREDIT', 'ETB'), ($4, $2, $3, 400, 'DEBIT', 'ETB')`,
          [crypto.randomUUID(), journalId, merchantAAccountId, crypto.randomUUID()]
        );
      })
    ).rejects.toThrow(/unbalanced/i);

    // Ensure transaction rolled back completely
    const checkPayment = await pool.query(`SELECT id FROM payments WHERE id = $1`, [paymentId]);
    expect(checkPayment.rows.length).toBe(0);

    // Posted ledger entries cannot be updated or deleted
    const existingEntry = await pool.query<{ id: string }>(
      `SELECT id FROM ledger_entries WHERE account_id = $1 LIMIT 1`,
      [merchantAAccountId]
    );
    const entryId = existingEntry.rows[0]!.id;

    await expect(
      pool.query(`UPDATE ledger_entries SET amount = 999 WHERE id = $1`, [entryId])
    ).rejects.toThrow(/append-only/i);

    await expect(
      pool.query(`DELETE FROM ledger_entries WHERE id = $1`, [entryId])
    ).rejects.toThrow(/append-only/i);
  });
});
