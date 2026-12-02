import fs from 'node:fs';
import path from 'node:path';
import Joi from 'joi';

export type NodeEnv = 'development' | 'test' | 'production';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly host: string;
  readonly port: number;
  readonly logLevel: LogLevel;
  readonly databaseUrl: string;
  readonly migrationDatabaseUrl: string;
  readonly dbPoolMax: number;
  readonly dbIdleTimeoutMs: number;
  readonly dbConnectionTimeoutMs: number;
  readonly dbStatementTimeoutMs: number;
  readonly jwtSecret: string;
  readonly jwtIssuer: string;
  readonly jwtAudience: string;
  readonly requestTimeoutMs: number;
  readonly shutdownTimeoutMs: number;
  readonly bodyLimitBytes: number;
  readonly rateLimitWindowMs: number;
  readonly rateLimitMaxRequests: number;
  readonly docsEnabled: boolean;
}

interface ValidatedEnv {
  NODE_ENV: NodeEnv;
  HOST: string;
  PORT: number;
  LOG_LEVEL: LogLevel;
  DATABASE_URL: string;
  MIGRATION_DATABASE_URL?: string;
  DB_POOL_MAX: number;
  DB_IDLE_TIMEOUT_MS: number;
  DB_CONNECTION_TIMEOUT_MS: number;
  DB_STATEMENT_TIMEOUT_MS: number;
  JWT_SECRET: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
  REQUEST_TIMEOUT_MS: number;
  SHUTDOWN_TIMEOUT_MS: number;
  BODY_LIMIT_BYTES: number;
  RATE_LIMIT_WINDOW_MS: number;
  RATE_LIMIT_MAX_REQUESTS: number;
  DOCS_ENABLED: boolean;
}

const envSchema = Joi.object<ValidatedEnv>({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').required(),
  HOST: Joi.string().trim().min(1).required(),
  PORT: Joi.number().integer().min(1).max(65535).required(),
  LOG_LEVEL: Joi.string().valid('debug', 'info', 'warn', 'error').default('info'),
  DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .required(),
  MIGRATION_DATABASE_URL: Joi.string()
    .uri({ scheme: ['postgres', 'postgresql'] })
    .optional(),
  DB_POOL_MAX: Joi.number().integer().min(1).max(100).default(10),
  DB_IDLE_TIMEOUT_MS: Joi.number().integer().min(1000).default(30000),
  DB_CONNECTION_TIMEOUT_MS: Joi.number().integer().min(100).default(5000),
  DB_STATEMENT_TIMEOUT_MS: Joi.number().integer().min(100).default(5000),
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_ISSUER: Joi.string().trim().min(1).default('payflow-admin'),
  JWT_AUDIENCE: Joi.string().trim().min(1).default('payflow-api'),
  REQUEST_TIMEOUT_MS: Joi.number().integer().positive().required(),
  SHUTDOWN_TIMEOUT_MS: Joi.number().integer().positive().default(10000),
  BODY_LIMIT_BYTES: Joi.number().integer().positive().default(1048576),
  RATE_LIMIT_WINDOW_MS: Joi.number().integer().positive().default(60000),
  RATE_LIMIT_MAX_REQUESTS: Joi.number().integer().positive().default(100),
  DOCS_ENABLED: Joi.boolean().default(true)
}).unknown(true);

/**
 * Loads .env from the working directory if present, without overwriting existing env vars.
 */
function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

/**
 * Validates environment variables with Joi and returns an immutable allowlisted config.
 * Never includes raw environment values or secrets in thrown error messages.
 */
export function loadConfig(rawEnv?: NodeJS.ProcessEnv): AppConfig {
  if (rawEnv === undefined) {
    loadDotEnvIfPresent();
  }
  const sourceEnv = rawEnv ?? process.env;
  const result = envSchema.validate(sourceEnv, {
    abortEarly: false,
    convert: true
  });

  if (result.error) {
    const fields = result.error.details
      .map((detail) => detail.path.join('.'))
      .filter((path) => path.length > 0);
    const uniqueFields = Array.from(new Set(fields));
    throw new Error(
      `Invalid application configuration: ${uniqueFields.join(', ') || 'validation failed'}`
    );
  }

  const value = result.value;

  return Object.freeze({
    nodeEnv: value.NODE_ENV,
    host: value.HOST,
    port: value.PORT,
    logLevel: value.LOG_LEVEL,
    databaseUrl: value.DATABASE_URL,
    migrationDatabaseUrl: value.MIGRATION_DATABASE_URL ?? value.DATABASE_URL,
    dbPoolMax: value.DB_POOL_MAX,
    dbIdleTimeoutMs: value.DB_IDLE_TIMEOUT_MS,
    dbConnectionTimeoutMs: value.DB_CONNECTION_TIMEOUT_MS,
    dbStatementTimeoutMs: value.DB_STATEMENT_TIMEOUT_MS,
    jwtSecret: value.JWT_SECRET,
    jwtIssuer: value.JWT_ISSUER,
    jwtAudience: value.JWT_AUDIENCE,
    requestTimeoutMs: value.REQUEST_TIMEOUT_MS,
    shutdownTimeoutMs: value.SHUTDOWN_TIMEOUT_MS,
    bodyLimitBytes: value.BODY_LIMIT_BYTES,
    rateLimitWindowMs: value.RATE_LIMIT_WINDOW_MS,
    rateLimitMaxRequests: value.RATE_LIMIT_MAX_REQUESTS,
    docsEnabled: value.NODE_ENV === 'production' ? false : value.DOCS_ENABLED
  });
}
