export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'CONFLICT'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'RATE_LIMIT_EXCEEDED'
  | 'REQUEST_TIMEOUT'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ErrorDetail {
  readonly field?: string;
  readonly message: string;
}

export interface ErrorEnvelope {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly requestId: string;
    readonly details?: readonly ErrorDetail[];
  };
}

/**
 * Base application error mapped to a deterministic HTTP status and error code.
 * Client-facing serialization never exposes stack traces or internal secrets.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: readonly ErrorDetail[];
  public readonly expose: boolean;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    options?: { details?: readonly ErrorDetail[]; expose?: boolean; cause?: unknown }
  ) {
    super(message, { cause: options?.cause });
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = options?.details;
    this.expose = options?.expose ?? statusCode < 500;
  }

  public toEnvelope(requestId: string): ErrorEnvelope {
    return {
      error: {
        code: this.code,
        message: this.expose ? this.message : 'Internal server error',
        requestId,
        ...(this.expose && this.details && this.details.length > 0
          ? { details: this.details }
          : {})
      }
    };
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details?: readonly ErrorDetail[]) {
    super(400, 'VALIDATION_ERROR', message, { details, expose: true });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message, { expose: true });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Insufficient permissions') {
    super(403, 'FORBIDDEN', message, { expose: true });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, 'NOT_FOUND', message, { expose: true });
  }
}

export class MethodNotAllowedError extends AppError {
  constructor(message = 'Method not allowed') {
    super(405, 'METHOD_NOT_ALLOWED', message, { expose: true });
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Resource conflict') {
    super(409, 'CONFLICT', message, { expose: true });
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = 'Request payload exceeds maximum allowed size') {
    super(413, 'PAYLOAD_TOO_LARGE', message, { expose: true });
  }
}

export class UnsupportedMediaTypeError extends AppError {
  constructor(message = 'Content-Type must be application/json') {
    super(415, 'UNSUPPORTED_MEDIA_TYPE', message, { expose: true });
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message = 'Too many requests') {
    super(429, 'RATE_LIMIT_EXCEEDED', message, { expose: true });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class RequestTimeoutError extends AppError {
  constructor(message = 'Request deadline exceeded') {
    super(408, 'REQUEST_TIMEOUT', message, { expose: true });
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable') {
    super(503, 'SERVICE_UNAVAILABLE', message, { expose: true });
  }
}

export class InternalError extends AppError {
  constructor(message = 'Internal server error', cause?: unknown) {
    super(500, 'INTERNAL_ERROR', message, { expose: false, cause });
  }
}

/**
 * Converts an unknown thrown value into a safe AppError instance.
 */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  return new InternalError('Internal server error', err);
}
