import type { RateLimiter } from '../../infrastructure/http/rate-limiter';
import type { Middleware } from '../../infrastructure/http/router';
import {
  ForbiddenError,
  UnauthorizedError
} from '../../shared/errors';
import type { ApiKeyLookup } from './api-key';
import { verifyMerchantApiKey } from './api-key';
import type { JwtVerificationOptions } from './jwt';
import { verifyAdminJwt } from './jwt';

/**
 * Authenticates requests presenting an X-API-Key header and attaches merchant tenant context.
 */
export function authenticateMerchant(lookup: ApiKeyLookup): Middleware {
  return async (ctx, next) => {
    const rawHeader = ctx.headers['x-api-key'];
    const rawKey = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    if (!rawKey || rawKey.trim().length === 0) {
      throw new UnauthorizedError('Missing X-API-Key header');
    }

    const record = await verifyMerchantApiKey(rawKey.trim(), lookup);
    ctx.auth = {
      type: 'merchant',
      subjectId: record.keyId,
      merchantId: record.merchantId,
      scopes: record.scopes
    };

    await next();
  };
}

/**
 * Authenticates requests presenting an Authorization: Bearer <JWT> header.
 */
export function authenticateAdmin(
  options: Omit<JwtVerificationOptions, 'nowSeconds'>
): Middleware {
  return async (ctx, next) => {
    const rawHeader: unknown = ctx.headers['authorization'];
    const authHeader =
      typeof rawHeader === 'string'
        ? rawHeader
        : Array.isArray(rawHeader) && typeof rawHeader[0] === 'string'
          ? rawHeader[0]
          : undefined;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing Bearer authorization header');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedError('Empty Bearer token');
    }

    const claims = verifyAdminJwt(token, options);
    ctx.auth = {
      type: 'admin',
      subjectId: claims.sub,
      scopes: claims.scopes ?? []
    };

    await next();
  };
}

/**
 * Enforces that the authenticated principal holds the required permission scope.
 */
export function requireScope(requiredScope: string): Middleware {
  return async (ctx, next) => {
    if (!ctx.auth) {
      throw new UnauthorizedError('Authentication required');
    }

    if (
      !ctx.auth.scopes.includes(requiredScope) &&
      !ctx.auth.scopes.includes('*')
    ) {
      throw new ForbiddenError(`Missing required scope: ${requiredScope}`);
    }

    await next();
  };
}

/**
 * Applies rate limiting keyed by authenticated merchant/subject or remote IP.
 */
export function rateLimitMiddleware(limiter: RateLimiter): Middleware {
  return async (ctx, next) => {
    const key =
      ctx.auth?.merchantId ??
      ctx.auth?.subjectId ??
      ctx.req.socket.remoteAddress ??
      'unknown';

    const result = limiter.assertAllowed(key);
    ctx.res.setHeader('X-RateLimit-Limit', String(result.limit));
    ctx.res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    ctx.res.setHeader('X-RateLimit-Reset', String(result.resetAtEpochSeconds));

    await next();
  };
}
