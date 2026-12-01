import { RateLimitError } from '../../shared/errors';

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtEpochSeconds: number;
  readonly retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string): RateLimitResult;
  assertAllowed(key: string): RateLimitResult;
  clear(): void;
}

interface Bucket {
  count: number;
  resetAtMs: number;
}

/**
 * Creates an in-memory fixed-window rate limiter primitive.
 */
export function createRateLimiter(options: {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly now?: () => number;
}): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const now = options.now ?? (() => Date.now());

  const consume = (key: string): RateLimitResult => {
    const currentMs = now();
    let bucket = buckets.get(key);

    if (!bucket || currentMs >= bucket.resetAtMs) {
      bucket = {
        count: 0,
        resetAtMs: currentMs + options.windowMs
      };
      buckets.set(key, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, options.maxRequests - bucket.count);
    const resetAtEpochSeconds = Math.ceil(bucket.resetAtMs / 1000);
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAtMs - currentMs) / 1000));

    return {
      allowed: bucket.count <= options.maxRequests,
      limit: options.maxRequests,
      remaining,
      resetAtEpochSeconds,
      retryAfterSeconds
    };
  };

  const assertAllowed = (key: string): RateLimitResult => {
    const result = consume(key);
    if (!result.allowed) {
      throw new RateLimitError(result.retryAfterSeconds);
    }
    return result;
  };

  return {
    consume,
    assertAllowed,
    clear: () => buckets.clear()
  };
}
