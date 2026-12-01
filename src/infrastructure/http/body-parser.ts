import type { IncomingMessage } from 'node:http';
import {
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError
} from '../../shared/errors';

const METHODS_WITH_BODY = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function hasRequestBody(req: IncomingMessage): boolean {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!METHODS_WITH_BODY.has(method)) {
    return false;
  }

  const contentLength = req.headers['content-length'];
  const transferEncoding = req.headers['transfer-encoding'];

  if (transferEncoding !== undefined) {
    return true;
  }

  if (contentLength !== undefined) {
    const parsed = Number(contentLength);
    return Number.isFinite(parsed) && parsed > 0;
  }

  return false;
}

/**
 * Reads and parses a bounded JSON request body.
 * Enforces Content-Type: application/json and maxBytes limit.
 */
export async function parseJsonBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<unknown> {
  if (!hasRequestBody(req)) {
    return undefined;
  }

  const contentType = req.headers['content-type'];
  const normalizedType = typeof contentType === 'string' ? contentType.toLowerCase() : '';
  if (!normalizedType.startsWith('application/json')) {
    throw new UnsupportedMediaTypeError('Content-Type must be application/json');
  }

  const declaredLength = req.headers['content-length'];
  if (typeof declaredLength === 'string') {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new PayloadTooLargeError(
        `Request payload exceeds maximum allowed size of ${maxBytes} bytes`
      );
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    totalBytes += buffer.length;

    if (totalBytes > maxBytes) {
      req.destroy();
      throw new PayloadTooLargeError(
        `Request payload exceeds maximum allowed size of ${maxBytes} bytes`
      );
    }

    chunks.push(buffer);
  }

  if (totalBytes === 0) {
    return undefined;
  }

  const rawText = Buffer.concat(chunks).toString('utf8');
  try {
    return JSON.parse(rawText) as unknown;
  } catch {
    throw new ValidationError('Malformed JSON request body');
  }
}
