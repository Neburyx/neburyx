import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { reportFromFailure } from '../source-test/report.js';
import { mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { recordSourceCheck, type SourceCheck } from './source-checks-repository.js';

const [source] = mappingOf(sourceWith('alpha')).sources;
if (source === undefined) throw new Error('the mapping holds no source');
const CHECK: SourceCheck = {
  id: '0192f000-0000-7000-8000-000000000001',
  report: reportFromFailure(source, 'unreachable', '2026-01-02T03:04:05.000Z'),
  triggeredBy: null,
  identityHash: 'identity',
  configHash: 'config',
};

/** A pool that only notes what it was asked, in order. */
function notingPool() {
  const done: string[] = [];
  const client = {
    query: (text: string) => {
      done.push(text.trim().split(/\s+/).slice(0, text.startsWith('SELECT') ? 4 : 1).join(' '));
      return Promise.resolve({ rowCount: 1, rows: [], command: text });
    },
    release: () => undefined,
  };
  return { done, pool: { connect: () => (done.push('connect'), Promise.resolve(client)) } as unknown as pg.Pool };
}

describe('the look of a stored source check', () => {
  it('is asked once the connection and the source row are held, before anything is written', async () => {
    const { done, pool } = notingPool();
    await recordSourceCheck(pool, CHECK, () => (done.push('look'), Promise.resolve()));
    expect(done).toEqual(['connect', 'BEGIN', 'SELECT 1 FROM sources', 'look', 'INSERT', 'DELETE', 'UPDATE', 'COMMIT']);
  });

  it('keeps nothing when it rejects', async () => {
    const { done, pool } = notingPool();
    const refusal = new Error('refused');
    await expect(recordSourceCheck(pool, CHECK, () => Promise.reject(refusal))).rejects.toBe(refusal);
    expect(done).toEqual(['connect', 'BEGIN', 'SELECT 1 FROM sources', 'ROLLBACK']);
  });
});
