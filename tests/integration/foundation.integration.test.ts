import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { loadConfig } from '../../src/config/env';
import { runMigrations } from '../../src/infrastructure/database/migrator';
import { createDatabasePool, type DatabasePool } from '../../src/infrastructure/database/pool';
import { createHttpServer, type ManagedHttpServer } from '../../src/infrastructure/http/http-server';
import { createLogger } from '../../src/infrastructure/logging/logger';

const DB_URL =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://payflow_app:payflow_app_dev@127.0.0.1:5432/payflow';

const silentLogger = createLogger({ level: 'error', write: () => undefined });

describe('PayFlow v0.1.0 Foundation Integration', () => {
  let pool: DatabasePool;
  let dbAvailable = false;
  let server: ManagedHttpServer;
  let baseUrl: string;

  beforeAll(async () => {
    pool = createDatabasePool({
      connectionString: DB_URL,
      max: 5,
      idleTimeoutMillis: 5000,
      connectionTimeoutMillis: 1500,
      statementTimeoutMillis: 3000
    });

    try {
      await pool.checkConnectivity();
      dbAvailable = true;
    } catch {
      dbAvailable = false;
    }

    const config = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3000',
      DATABASE_URL: DB_URL,
      JWT_SECRET: 'integration-test-jwt-secret-at-least-32-chars',
      REQUEST_TIMEOUT_MS: '5000',
      DOCS_ENABLED: 'true'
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
  });

  afterAll(async () => {
    if (server) {
      await server.close();
    } else if (pool) {
      await pool.close();
    }
  });

  it('serves /health/live regardless of database state', async () => {
    const res = await fetch(`${baseUrl}/health/live`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      service: string;
      version: string;
    };
    expect(body.status).toBe('alive');
    expect(body.service).toBe('payflow-payment-engine');
    expect(body.version).toBe('1.0.0');
  });

  it('serves OpenAPI 3.1.0 JSON and Swagger UI matching documented routes', async () => {
    const specRes = await fetch(`${baseUrl}/openapi.json`);
    expect(specRes.status).toBe(200);
    const spec = (await specRes.json()) as {
      openapi: string;
      info: { version: string };
      paths: Record<string, unknown>;
      components: { securitySchemes: Record<string, unknown> };
    };
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.version).toBe('1.0.0');
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining(['/health/live', '/health/ready', '/api/v1/payments'])
    );
    expect(spec.components.securitySchemes).toHaveProperty('MerchantKey');
    expect(spec.components.securitySchemes).toHaveProperty('AdminBearer');

    const docsRes = await fetch(`${baseUrl}/docs`);
    expect(docsRes.status).toBe(200);
    const html = await docsRes.text();
    expect(html).toContain('SwaggerUIBundle');
    expect(html).toContain('/openapi.json');

    const cssRes = await fetch(`${baseUrl}/docs/assets/swagger-ui.css`);
    expect(cssRes.status).toBe(200);
  });

  it('runs migrations idempotently and reports /health/ready 200 when PostgreSQL is reachable', async () => {
    if (!dbAvailable) {
      return;
    }

    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    const first = await runMigrations(pool, migrationsDir);
    const second = await runMigrations(pool, migrationsDir);

    expect(first.applied.length + first.skipped.length).toBeGreaterThanOrEqual(1);
    expect(second.applied).toHaveLength(0);
    expect(second.skipped).toContain('001_init_foundation.sql');
    expect(second.skipped).toContain('003_remove_static_foundation_data.sql');

    const foundationTable = await pool.query<{ removed: boolean }>(
      "SELECT to_regclass('public.foundation_metadata') IS NULL AS removed"
    );
    expect(foundationTable.rows[0]?.removed).toBe(true);

    const readyRes = await fetch(`${baseUrl}/health/ready`);
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as {
      status: string;
      checks: { database: string };
    };
    expect(readyBody.status).toBe('ready');
    expect(readyBody.checks.database).toBe('up');
  });

  it('returns 503 on /health/ready when database is unavailable', async () => {
    const downPool: Pick<DatabasePool, 'checkReadiness'> = {
      checkReadiness: () => Promise.resolve(false)
    };
    const config = loadConfig({
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: '3000',
      DATABASE_URL: DB_URL,
      JWT_SECRET: 'integration-test-jwt-secret-at-least-32-chars',
      REQUEST_TIMEOUT_MS: '5000',
      DOCS_ENABLED: 'false'
    });

    const downRouter = await createApp({ config, pool: downPool });
    const downServer = createHttpServer({
      router: downRouter,
      logger: silentLogger,
      host: '127.0.0.1',
      port: 0,
      requestTimeoutMs: 2000,
      shutdownTimeoutMs: 1000,
      bodyLimitBytes: 1024
    });

    const addr = await downServer.start();
    try {
      const res = await fetch(`http://${addr.host}:${addr.port}/health/ready`);
      expect(res.status).toBe(503);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
    } finally {
      await downServer.close();
    }
  });
});
