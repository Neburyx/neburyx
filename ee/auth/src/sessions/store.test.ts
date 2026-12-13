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
