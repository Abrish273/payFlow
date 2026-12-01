import http from 'node:http';
import type { Socket } from 'node:net';
import {
  RateLimitError,
  RequestTimeoutError,
  toAppError
} from '../../shared/errors';
import type { Logger } from '../logging/logger';
import { resolveRequestId } from './request-id';
import type { HttpMethod, RequestContext, Router } from './router';
import { sendJson } from './router';

export interface HttpServerOptions {
  readonly router: Router;
  readonly logger: Logger;
  readonly host: string;
  readonly port: number;
  readonly requestTimeoutMs: number;
  readonly shutdownTimeoutMs: number;
  readonly bodyLimitBytes: number;
  readonly onShutdown?: () => Promise<void>;
}

export interface ManagedHttpServer {
  readonly server: http.Server;
  start(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
}

function parseQuery(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const key of searchParams.keys()) {
    const all = searchParams.getAll(key);
    query[key] = all.length > 1 ? all : (all[0] ?? '');
  }
  return query;
}

/**
 * Creates a native Node.js HTTP server with request deadlines, structured logging,
 * error envelope serialization, and graceful connection draining on shutdown.
 */
export function createHttpServer(options: HttpServerOptions): ManagedHttpServer {
  const activeConnections = new Set<Socket>();
  const activeRequests = new Set<http.ServerResponse>();
  let isShuttingDown = false;

  const server = http.createServer((req, res) => {
    const startNs = process.hrtime.bigint();
    const requestId = resolveRequestId(req);
    res.setHeader('X-Request-Id', requestId);

    if (isShuttingDown) {
      res.setHeader('Connection', 'close');
      sendJson(res, 503, {
        error: {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Server is shutting down',
          requestId
        }
      });
      return;
    }

    activeRequests.add(res);

    let timedOut = false;
    const deadlineTimer = setTimeout(() => {
      timedOut = true;
      if (!res.writableEnded) {
        const timeoutErr = new RequestTimeoutError();
        sendJson(res, timeoutErr.statusCode, timeoutErr.toEnvelope(requestId));
      }
    }, options.requestTimeoutMs);
    deadlineTimer.unref();

    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const method = (req.method ?? 'GET').toUpperCase() as HttpMethod;
    const reqLogger = options.logger.child({ requestId });

    res.on('finish', () => {
      clearTimeout(deadlineTimer);
      activeRequests.delete(res);
      const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      reqLogger.info('http_request', {
        method,
        path: parsedUrl.pathname,
        statusCode: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100
      });
    });

    res.on('close', () => {
      clearTimeout(deadlineTimer);
      activeRequests.delete(res);
    });

    const ctx: RequestContext = {
      req,
      res,
      requestId,
      method,
      path: parsedUrl.pathname,
      headers: req.headers,
      params: {},
      query: parseQuery(parsedUrl.searchParams),
      body: undefined,
      logger: reqLogger
    };

    void (async () => {
      try {
        await options.router.dispatch(ctx, options.bodyLimitBytes);
        if (!res.writableEnded && !timedOut) {
          res.statusCode = 204;
          res.end();
        }
      } catch (err) {
        if (timedOut || res.writableEnded) {
          return;
        }
        const appError = toAppError(err);
        if (appError instanceof RateLimitError) {
          res.setHeader('Retry-After', String(appError.retryAfterSeconds));
        }
        if (appError.statusCode >= 500) {
          reqLogger.error('http_request_error', {
            method,
            path: parsedUrl.pathname,
            statusCode: appError.statusCode,
            error: err
          });
        }
        sendJson(res, appError.statusCode, appError.toEnvelope(requestId));
      }
    })();
  });

  server.on('connection', (socket) => {
    activeConnections.add(socket);
    socket.on('close', () => {
      activeConnections.delete(socket);
    });
  });

  const start = (): Promise<{ host: string; port: number }> =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port, options.host, () => {
        server.removeListener('error', reject);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          resolve({ host: addr.address, port: addr.port });
        } else {
          resolve({ host: options.host, port: options.port });
        }
      });
    });

  const close = async (): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    await new Promise<void>((resolve) => {
      const forceTimer = setTimeout(() => {
        for (const socket of activeConnections) {
          socket.destroy();
        }
        resolve();
      }, options.shutdownTimeoutMs);
      forceTimer.unref();

      server.close(() => {
        clearTimeout(forceTimer);
        resolve();
      });

      if (activeRequests.size === 0) {
        server.closeIdleConnections?.();
      }
    });

    if (options.onShutdown) {
      await options.onShutdown();
    }
  };

  return { server, start, close };
}
