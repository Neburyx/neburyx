import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createExportStore } from './exports-repository.js';

/** A pool that only notes what it was asked, in order. */
function notingPool() {
  const done: string[] = [];
  const query = (text: string) => {
    done.push(text.trim().split(/\s+/).slice(0, 1).join(' '));
    return Promise.resolve({ rowCount: 1, rows: [], command: text });
  };
  const pool = { query, connect: () => (done.push('connect'), Promise.resolve({ query, release: () => undefined })) };
  return { done, pool: pool as unknown as pg.Pool };
}

const finish = (pool: pg.Pool, look?: () => Promise<void>) => createExportStore(pool).finishIdempotent('0192f000-0000-7000-8000-000000000001', 'k'.repeat(16), '2026-01-02T03:04:05.000Z', 200, { data: 1 }, undefined, look);

describe('the look of an answer kept under a key', () => {
  it('is asked once the connection and the row are held, before the write is committed', async () => {
    const { done, pool } = notingPool();
    await finish(pool, () => (done.push('look'), Promise.resolve()));
    expect(done).toEqual(['connect', 'BEGIN', 'UPDATE', 'look', 'COMMIT']);
  });

  it('keeps nothing when it rejects', async () => {
    const { done, pool } = notingPool();
    const refusal = new Error('refused');
    await expect(finish(pool, () => Promise.reject(refusal))).rejects.toBe(refusal);
    expect(done).toEqual(['connect', 'BEGIN', 'UPDATE', 'ROLLBACK']);
  });

  it('takes one statement where there is nothing to ask', async () => {
    const { done, pool } = notingPool();
    await finish(pool);
    expect(done).toEqual(['UPDATE']);
  });
});
