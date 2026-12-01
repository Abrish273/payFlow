import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config/env';

const VALID_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: '3000',
  DATABASE_URL: 'postgres://payflow:secret@127.0.0.1:5432/payflow',
  JWT_SECRET: 'super-secret-jwt-key-with-at-least-32-chars',
  REQUEST_TIMEOUT_MS: '5000',
  EXTRA_UNRELATED_VAR: 'should-not-appear'
};

describe('loadConfig', () => {
  it('loads and freezes an allowlisted configuration', () => {
    const config = loadConfig(VALID_ENV);

    expect(config.nodeEnv).toBe('test');
    expect(config.port).toBe(3000);
    expect(config.host).toBe('127.0.0.1');
    expect(config.requestTimeoutMs).toBe(5000);
    expect(config.docsEnabled).toBe(true);
    expect(Object.isFrozen(config)).toBe(true);
    expect('EXTRA_UNRELATED_VAR' in config).toBe(false);
  });

  it('disables docs in production regardless of DOCS_ENABLED', () => {
    const config = loadConfig({
      ...VALID_ENV,
      NODE_ENV: 'production',
      DOCS_ENABLED: 'true'
    });

    expect(config.docsEnabled).toBe(false);
  });

  it('fails fast on invalid config without leaking secret values', () => {
    const secret = 'short-secret-leak-check';
    let thrown: unknown;

    try {
      loadConfig({
        ...VALID_ENV,
        JWT_SECRET: secret,
        PORT: 'not-a-port'
      });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    const message = (thrown as Error).message;
    expect(message).toContain('JWT_SECRET');
    expect(message).toContain('PORT');
    expect(message).not.toContain(secret);
    expect(message).not.toContain(VALID_ENV.DATABASE_URL as string);
  });
});
