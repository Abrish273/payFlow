import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/infrastructure/logging/logger';

describe('createLogger', () => {
  it('writes structured JSON logs and filters below configured level', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'info',
      write: (line) => lines.push(line)
    });

    logger.debug('ignored_debug', { foo: 'bar' });
    logger.info('request_done', { statusCode: 200 });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(parsed.level).toBe('info');
    expect(parsed.message).toBe('request_done');
    expect(parsed.statusCode).toBe(200);
    expect(typeof parsed.timestamp).toBe('string');
  });

  it('redacts credentials and sensitive nested payload fields', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'debug',
      write: (line) => lines.push(line)
    }).child({ requestId: 'req-123' });

    logger.info('auth_attempt', {
      authorization: 'Bearer super-secret-token',
      headers: {
        'x-api-key': 'pf_test_12345678_secretvalue',
        'content-type': 'application/json'
      },
      nested: {
        password: 'my-password',
        jwt_secret: 'abc'
      }
    });

    const parsed = JSON.parse(lines[0] ?? '{}') as {
      requestId: string;
      authorization: string;
      headers: Record<string, string>;
      nested: Record<string, string>;
    };

    expect(parsed.requestId).toBe('req-123');
    expect(parsed.authorization).toBe('[REDACTED]');
    expect(parsed.headers['x-api-key']).toBe('[REDACTED]');
    expect(parsed.headers['content-type']).toBe('application/json');
    expect(parsed.nested.password).toBe('[REDACTED]');
    expect(parsed.nested.jwt_secret).toBe('[REDACTED]');
  });
});
