import { describe, expect, it } from 'vitest';
import { AppError } from '../../errors.js';
import { timeReads } from './refined.js';
import { SAMPLES_PER_POSITION } from './plan.js';

const page = { items: [{ returned: 25 }] };

describe('the timed reads of one refined case', () => {
  it('times every sample and returns the rows of the last page', async () => {
    const timed = await timeReads(async () => page, 'page');
    expect(timed).toMatchObject({ result: 25, timedOut: false });
    expect(timed.times).toHaveLength(SAMPLES_PER_POSITION);
  });

  it('stops at a transaction timeout, keeps the time it took and holds no result', async () => {
    let calls = 0;
    const timed = await timeReads(async () => {
      calls += 1;
      if (calls === 3) throw new AppError('QUERY_TIMEOUT');
      return page;
    }, 'page');
    expect(timed).toMatchObject({ result: 0, timedOut: true });
    expect(timed.times).toHaveLength(3);
    expect(calls).toBe(3);
  });

  it('does not take any other failure for a timeout', async () => {
    await expect(timeReads(async () => Promise.reject(new AppError('SOURCE_UNAVAILABLE')), 'page')).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    await expect(timeReads(async () => Promise.reject(new Error('boom')), 'page')).rejects.toThrow('boom');
  });
});
