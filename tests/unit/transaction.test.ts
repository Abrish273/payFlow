import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { withTransaction } from '../../src/infrastructure/database/transaction';

describe('withTransaction', () => {
  it('commits on success and always releases the client', async () => {
    const queries: string[] = [];
    let released = false;

    const fakeClient = {
      query: (sql: string) => {
        queries.push(sql);
        return Promise.resolve({ rows: [] });
      },
      release: () => {
        released = true;
      }
    } as unknown as PoolClient;

    const result = await withTransaction(
      { connect: () => Promise.resolve(fakeClient) },
      () => {
        queries.push('WORK');
        return Promise.resolve(42);
      }
    );

    expect(result).toBe(42);
    expect(queries).toEqual(['BEGIN', 'WORK', 'COMMIT']);
    expect(released).toBe(true);
  });

  it('rolls back on error and releases the client', async () => {
    const queries: string[] = [];
    let released = false;

    const fakeClient = {
      query: (sql: string) => {
        queries.push(sql);
        return Promise.resolve({ rows: [] });
      },
      release: () => {
        released = true;
      }
    } as unknown as PoolClient;

    await expect(
      withTransaction({ connect: () => Promise.resolve(fakeClient) }, () => {
        queries.push('WORK');
        return Promise.reject(new Error('boom'));
      })
    ).rejects.toThrow('boom');

    expect(queries).toEqual(['BEGIN', 'WORK', 'ROLLBACK']);
    expect(released).toBe(true);
  });
});
