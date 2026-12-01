import { describe, expect, it } from 'vitest';
import { Router, sendJson } from '../../src/infrastructure/http/router';
import { createHttpServer } from '../../src/infrastructure/http/http-server';
import { createLogger } from '../../src/infrastructure/logging/logger';
import {
  hashApiKey,
  verifyMerchantApiKey,
  type MerchantApiKeyRecord
} from '../../src/modules/auth/api-key';
import { signAdminJwt, verifyAdminJwt } from '../../src/modules/auth/jwt';
import {
  authenticateAdmin,
  authenticateMerchant,
  requireScope
} from '../../src/modules/auth/middleware';

const JWT_SECRET = 'test-jwt-secret-with-at-least-32-characters';
const silentLogger = createLogger({ level: 'error', write: () => undefined });

describe('Auth primitives', () => {
  it('verifies valid HS256 admin JWT and rejects invalid/expired tokens', () => {
    const now = 1_700_000_000;
    const token = signAdminJwt(
      {
        sub: 'admin_1',
        iss: 'payflow-admin',
        aud: 'payflow-api',
        exp: now + 300,
        scopes: ['merchants:read']
      },
      JWT_SECRET
    );

    const claims = verifyAdminJwt(token, {
      secret: JWT_SECRET,
      issuer: 'payflow-admin',
      audience: 'payflow-api',
      nowSeconds: now
    });
    expect(claims.sub).toBe('admin_1');

    expect(() =>
      verifyAdminJwt(token, {
        secret: JWT_SECRET,
        issuer: 'payflow-admin',
        audience: 'payflow-api',
        nowSeconds: now + 301
      })
    ).toThrow(/expired/i);

    expect(() =>
      verifyAdminJwt(token, {
        secret: JWT_SECRET,
        issuer: 'wrong-issuer',
        audience: 'payflow-api',
        nowSeconds: now
      })
    ).toThrow(/issuer/i);

    expect(() =>
      verifyAdminJwt(token, {
        secret: 'wrong-secret-with-at-least-32-characters',
        issuer: 'payflow-admin',
        audience: 'payflow-api',
        nowSeconds: now
      })
    ).toThrow(/signature/i);
  });

  it('verifies merchant API key with constant-time hash comparison', async () => {
    const rawKey = 'pf_test_abc12345_secretkeymaterial1234567890';
    const record: MerchantApiKeyRecord = {
      keyId: 'key_1',
      merchantId: 'merch_1',
      keyHashHex: hashApiKey(rawKey),
      scopes: ['payments:write'],
      active: true
    };

    const lookup = (prefix: string) =>
      Promise.resolve(prefix === 'pf_test_abc12345' ? record : null);

    const verified = await verifyMerchantApiKey(rawKey, lookup);
    expect(verified.merchantId).toBe('merch_1');

    await expect(
      verifyMerchantApiKey('pf_test_abc12345_wrongsecretmaterial123456', lookup)
    ).rejects.toThrow(/Invalid or inactive/i);

    await expect(verifyMerchantApiKey('bad-format', lookup)).rejects.toThrow(
      /format/i
    );
  });

  it('attaches tenant context and enforces required scopes in middleware', async () => {
    const rawKey = 'pf_live_12345678_supersecretapikeymaterial1234';
    const lookup = (prefix: string): Promise<MerchantApiKeyRecord | null> =>
      Promise.resolve(
        prefix === 'pf_live_12345678'
          ? {
              keyId: 'key_live_1',
              merchantId: 'merch_42',
              keyHashHex: hashApiKey(rawKey),
              scopes: ['payments:read'],
              active: true
            }
          : null
      );

    const router = new Router();
    router.get(
      '/merchant-check',
      (ctx) => sendJson(ctx.res, 200, { auth: ctx.auth }),
      {
        middlewares: [
          authenticateMerchant(lookup),
          requireScope('payments:read')
        ]
      }
    );
    router.get(
      '/merchant-write',
      (ctx) => sendJson(ctx.res, 200, { ok: true }),
      {
        middlewares: [
          authenticateMerchant(lookup),
          requireScope('payments:write')
        ]
      }
    );
    router.get(
      '/admin-check',
      (ctx) => sendJson(ctx.res, 200, { auth: ctx.auth }),
      {
        middlewares: [
          authenticateAdmin({
            secret: JWT_SECRET,
            issuer: 'payflow-admin',
            audience: 'payflow-api'
          }),
          requireScope('admin:audit')
        ]
      }
    );

    const server = createHttpServer({
      router,
      logger: silentLogger,
      host: '127.0.0.1',
      port: 0,
      requestTimeoutMs: 2000,
      shutdownTimeoutMs: 1000,
      bodyLimitBytes: 1024
    });

    const addr = await server.start();
    const baseUrl = `http://${addr.host}:${addr.port}`;

    try {
      const okMerchant = await fetch(`${baseUrl}/merchant-check`, {
        headers: { 'x-api-key': rawKey }
      });
      expect(okMerchant.status).toBe(200);
      const merchantBody = (await okMerchant.json()) as {
        auth: { merchantId: string; type: string };
      };
      expect(merchantBody.auth.merchantId).toBe('merch_42');
      expect(merchantBody.auth.type).toBe('merchant');

      const forbiddenMerchant = await fetch(`${baseUrl}/merchant-write`, {
        headers: { 'x-api-key': rawKey }
      });
      expect(forbiddenMerchant.status).toBe(403);

      const adminToken = signAdminJwt(
        {
          sub: 'admin_9',
          iss: 'payflow-admin',
          aud: 'payflow-api',
          exp: Math.floor(Date.now() / 1000) + 120,
          scopes: ['admin:audit']
        },
        JWT_SECRET
      );
      const okAdmin = await fetch(`${baseUrl}/admin-check`, {
        headers: { authorization: `Bearer ${adminToken}` }
      });
      expect(okAdmin.status).toBe(200);
    } finally {
      await server.close();
    }
  });
});
