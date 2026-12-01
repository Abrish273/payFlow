import Joi from 'joi';
import { afterEach, describe, expect, it } from 'vitest';
import { createHttpServer, type ManagedHttpServer } from '../../src/infrastructure/http/http-server';
import { createRateLimiter } from '../../src/infrastructure/http/rate-limiter';
import { Router, sendJson } from '../../src/infrastructure/http/router';
import { createLogger } from '../../src/infrastructure/logging/logger';
import { rateLimitMiddleware } from '../../src/modules/auth/middleware';

const silentLogger = createLogger({ level: 'error', write: () => undefined });

describe('HTTP pipeline', () => {
  const servers: ManagedHttpServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.close();
    }
  });

  async function startTestServer(
    configureRouter: (router: Router) => void,
    overrides?: { requestTimeoutMs?: number; bodyLimitBytes?: number }
  ): Promise<{ baseUrl: string; server: ManagedHttpServer }> {
    const router = new Router();
    configureRouter(router);

    const server = createHttpServer({
      router,
      logger: silentLogger,
      host: '127.0.0.1',
      port: 0,
      requestTimeoutMs: overrides?.requestTimeoutMs ?? 2000,
      shutdownTimeoutMs: 1000,
      bodyLimitBytes: overrides?.bodyLimitBytes ?? 1024
    });

    servers.push(server);
    const addr = await server.start();
    return { baseUrl: `http://${addr.host}:${addr.port}`, server };
  }

  it('propagates valid X-Request-Id and returns 404/405 error envelopes', async () => {
    const { baseUrl } = await startTestServer((router) => {
      router.get('/ping', (ctx) => {
        sendJson(ctx.res, 200, { ok: true });
      });
    });

    const notFoundRes = await fetch(`${baseUrl}/missing`, {
      headers: { 'x-request-id': 'req-abc-123' }
    });
    expect(notFoundRes.status).toBe(404);
    expect(notFoundRes.headers.get('x-request-id')).toBe('req-abc-123');
    const notFoundBody = (await notFoundRes.json()) as {
      error: { code: string; requestId: string };
    };
    expect(notFoundBody.error.code).toBe('NOT_FOUND');
    expect(notFoundBody.error.requestId).toBe('req-abc-123');

    const methodRes = await fetch(`${baseUrl}/ping`, { method: 'POST' });
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get('allow')).toBe('GET');
  });

  it('rejects unsupported media type, malformed JSON, oversized body, and unknown Joi fields', async () => {
    const { baseUrl } = await startTestServer(
      (router) => {
        router.post(
          '/items',
          (ctx) => {
            sendJson(ctx.res, 201, { received: ctx.body });
          },
          {
            schemas: {
              body: Joi.object({
                amount: Joi.number().integer().positive().required()
              }).required()
            }
          }
        );
      },
      { bodyLimitBytes: 64 }
    );

    const wrongType = await fetch(`${baseUrl}/items`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello'
    });
    expect(wrongType.status).toBe(415);

    const badJson = await fetch(`${baseUrl}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{bad'
    });
    expect(badJson.status).toBe(400);

    const oversized = await fetch(`${baseUrl}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 100, pad: 'x'.repeat(100) })
    });
    expect(oversized.status).toBe(413);

    const unknownField = await fetch(`${baseUrl}/items`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 100, unexpected: true })
    });
    expect(unknownField.status).toBe(400);
    const unknownBody = (await unknownField.json()) as {
      error: { code: string; details: Array<{ field: string }> };
    };
    expect(unknownBody.error.code).toBe('VALIDATION_ERROR');
    expect(unknownBody.error.details[0]?.field).toBe('body.unexpected');
  });

  it('enforces rate limits and hides internal error stack traces', async () => {
    const limiter = createRateLimiter({ windowMs: 60000, maxRequests: 2 });
    const { baseUrl } = await startTestServer((router) => {
      router.use(rateLimitMiddleware(limiter));
      router.get('/ok', (ctx) => sendJson(ctx.res, 200, { ok: true }));
      router.get('/boom', () => {
        throw new Error('sensitive db password leaked');
      });
    });

    const r1 = await fetch(`${baseUrl}/ok`);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('x-ratelimit-remaining')).toBe('1');

    const r2 = await fetch(`${baseUrl}/boom`);
    expect(r2.status).toBe(500);
    const boomBody = (await r2.json()) as {
      error: { code: string; message: string };
    };
    expect(boomBody.error.code).toBe('INTERNAL_ERROR');
    expect(boomBody.error.message).toBe('Internal server error');

    const r3 = await fetch(`${baseUrl}/ok`);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('retry-after')).toBeTruthy();
  });

  it('enforces request deadlines with 408 Request Timeout', async () => {
    const { baseUrl } = await startTestServer(
      (router) => {
        router.get('/slow', async (ctx) => {
          await new Promise((resolve) => setTimeout(resolve, 150));
          sendJson(ctx.res, 200, { ok: true });
        });
      },
      { requestTimeoutMs: 40 }
    );

    const res = await fetch(`${baseUrl}/slow`);
    expect(res.status).toBe(408);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('REQUEST_TIMEOUT');
  });
});
