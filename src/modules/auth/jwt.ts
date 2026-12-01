import crypto from 'node:crypto';
import { UnauthorizedError } from '../../shared/errors';

export interface AdminJwtClaims {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly exp: number;
  readonly iat?: number;
  readonly nbf?: number;
  readonly scopes?: readonly string[];
}

export interface JwtVerificationOptions {
  readonly secret: string;
  readonly issuer: string;
  readonly audience: string;
  readonly nowSeconds?: number;
}

function base64UrlDecode(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLength), 'base64');
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64url');
}

/**
 * Signs an HS256 JWT (primarily for testing and internal tooling).
 */
export function signAdminJwt(
  claims: Omit<AdminJwtClaims, 'iss' | 'aud'> & { iss?: string; aud?: string },
  secret: string
): string {
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${header}.${payload}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${signature}`;
}

/**
 * Verifies an HS256 admin JWT, enforcing algorithm, signature, issuer, audience, and expiration.
 */
export function verifyAdminJwt(
  token: string,
  options: JwtVerificationOptions
): AdminJwtClaims {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new UnauthorizedError('Malformed bearer token');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) {
    throw new UnauthorizedError('Malformed bearer token');
  }

  let header: { alg?: unknown; typ?: unknown };
  let payload: Partial<AdminJwtClaims>;

  try {
    header = JSON.parse(base64UrlDecode(headerSeg).toString('utf8')) as {
      alg?: unknown;
      typ?: unknown;
    };
    payload = JSON.parse(
      base64UrlDecode(payloadSeg).toString('utf8')
    ) as Partial<AdminJwtClaims>;
  } catch {
    throw new UnauthorizedError('Invalid bearer token encoding');
  }

  if (header.alg !== 'HS256') {
    throw new UnauthorizedError('Unsupported JWT algorithm');
  }

  const expectedSig = crypto
    .createHmac('sha256', options.secret)
    .update(`${headerSeg}.${payloadSeg}`)
    .digest();

  let actualSig: Buffer;
  try {
    actualSig = base64UrlDecode(sigSeg);
  } catch {
    throw new UnauthorizedError('Invalid JWT signature encoding');
  }

  if (
    actualSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(actualSig, expectedSig)
  ) {
    throw new UnauthorizedError('Invalid JWT signature');
  }

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    throw new UnauthorizedError('JWT missing expiration claim');
  }
  if (now >= payload.exp) {
    throw new UnauthorizedError('JWT has expired');
  }
  if (typeof payload.nbf === 'number' && now < payload.nbf) {
    throw new UnauthorizedError('JWT is not yet valid');
  }
  if (payload.iss !== options.issuer) {
    throw new UnauthorizedError('Invalid JWT issuer');
  }

  const audMatches = Array.isArray(payload.aud)
    ? payload.aud.includes(options.audience)
    : payload.aud === options.audience;
  if (!audMatches) {
    throw new UnauthorizedError('Invalid JWT audience');
  }

  if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    throw new UnauthorizedError('JWT missing subject claim');
  }

  if (
    payload.scopes !== undefined &&
    (!Array.isArray(payload.scopes) ||
      !payload.scopes.every((s) => typeof s === 'string'))
  ) {
    throw new UnauthorizedError('Invalid JWT scopes claim');
  }

  return payload as AdminJwtClaims;
}
