import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';

const VALID_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Extracts a safe client-supplied X-Request-Id header or generates a new UUID v4.
 */
export function resolveRequestId(req: IncomingMessage): string {
  const raw = req.headers['x-request-id'];
  const candidate = Array.isArray(raw) ? raw[0] : raw;

  if (typeof candidate === 'string' && VALID_REQUEST_ID_RE.test(candidate)) {
    return candidate;
  }

  return crypto.randomUUID();
}
