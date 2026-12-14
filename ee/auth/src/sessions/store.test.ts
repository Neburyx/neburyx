import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createSessionStore } from './store.js';

/** A pool whose person is active and whose COMMIT answers with the given command. */
function poolAnswering(command: string): pg.Pool {
  const query = (text: string) => Promise.resolve(text === 'COMMIT' ? { command, rows: [] } : { rows: [{ status: 'active' }] });
  return { connect: () => Promise.resolve({ query, release: () => undefined }) } as unknown as pg.Pool;
}

const limits = { absoluteMs: 3_600_000, idleMs: 600_000 };

describe('a session made in a transaction', () => {
  it('is given to nobody when the COMMIT answers ROLLBACK', async () => {
    await expect(createSessionStore({ pool: poolAnswering('ROLLBACK'), limits }).issue('person')).rejects.toThrow('the transaction was not committed');
  });

  it('is given once the transaction committed', async () => {
    await expect(createSessionStore({ pool: poolAnswering('COMMIT'), limits }).issue('person')).resolves.toEqual(expect.any(String));
  });
});

/** A client that records what it is asked and answers one changed row, or none. */
function clientAnswering(rowCount: number) {
  const asked: (readonly unknown[])[] = [];
  const query = (_text: string, values: readonly unknown[]) => {
    asked.push(values);
    return Promise.resolve({ rowCount });
  };
  return { asked, client: { query } as unknown as pg.PoolClient };
}

describe('a session that replaces another', () => {
  const at = new Date('2027-01-02T03:00:00.000Z');
  const expiresAt = new Date('2027-01-02T03:05:00.000Z');
  const store = () => createSessionStore({ pool: poolAnswering('COMMIT'), limits, now: () => at });

  it('is told the token of the session it makes', async () => {
    let told: string | undefined;

    const token = await store().issue('person', (_client, _transaction, issued) => {
      told = issued;
      return Promise.resolve(true);
    });

    expect(told).toBe(token);
  });

  it('is brought to the end of the one it replaces', async () => {
    const { asked, client } = clientAnswering(1);

    await expect(store().endBy(client, 'token', expiresAt)).resolves.toBe(true);

    // the new session, its end, the moment it is judged at
    expect(asked[0]?.slice(1)).toEqual([expiresAt, at]);
  });

  it('says so where that end has passed', async () => {
    await expect(store().endBy(clientAnswering(0).client, 'token', at)).resolves.toBe(false);
  });
});
