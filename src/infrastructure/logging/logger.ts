import type { LogLevel } from '../../config/env';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

const SENSITIVE_KEYS = new Set([
  'authorization',
  'x-api-key',
  'apikey',
  'api_key',
  'password',
  'secret',
  'jwt',
  'jwtsecret',
  'jwt_secret',
  'token',
  'access_token',
  'refresh_token',
  'database_url',
  'databaseurl',
  'migration_database_url',
  'cookie',
  'set-cookie',
  'cardnumber',
  'cvv',
  'pan'
]);

const REDACTED = '[REDACTED]';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively redacts sensitive fields and credentials from structured log metadata.
 */
export function redactValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message
    };
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((item) => redactValue(item, seen));
  }

  if (isPlainObject(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        out[key] = REDACTED;
      } else {
        out[key] = redactValue(val, seen);
      }
    }
    return out;
  }

  return value;
}

export interface LogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly requestId?: string;
  readonly [key: string]: unknown;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  readonly level: LogLevel;
  readonly write?: (line: string) => void;
  readonly bindings?: Record<string, unknown>;
}

/**
 * Creates a structured JSON logger with level filtering and automatic credential redaction.
 */
export function createLogger(options: LoggerOptions): Logger {
  const minWeight = LEVEL_WEIGHT[options.level];
  const write = options.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  const baseBindings = options.bindings ?? {};

  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>): void => {
    if (LEVEL_WEIGHT[level] < minWeight) {
      return;
    }

    const sanitizedMeta = redactValue({
      ...baseBindings,
      ...(meta ?? {})
    }) as Record<string, unknown>;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...sanitizedMeta
    };

    write(JSON.stringify(entry));
  };

  return {
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
    child: (bindings) =>
      createLogger({
        level: options.level,
        write,
        bindings: { ...baseBindings, ...bindings }
      })
  };
}
