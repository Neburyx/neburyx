import type { SavedLimits } from '@neburyx/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import type { SavedLimitsReader } from '../../../services/api/src/mapping/limits-in-force.js';
import { expectNothingLeft, finishAll, SOURCE, startRig, type Rig } from './rig.js';

let rig: Rig;
afterEach(async () => {
  await rig.close();
  expectNothingLeft(rig);
});

/** A rig whose saved limit of reads per person is whatever `row.userConcurrency` says when a read starts. */
async function rigWith(row: { userConcurrency: number }): Promise<Rig> {
  const current = (): SavedLimits => ({ version: 1, values: { maxPage: 50, maxHops: 4, timeoutMs: 5000, pathResultsCap: 25, userConcurrency: row.userConcurrency, sourceConcurrency: 32, queueWaitMs: 2000, heavyOpThreshold: 500 } });
  // one reader of its own for the gate: the rig's application has no saved limits, and what it kept for a request would answer in their place
  const answer = async () => new Map([[SOURCE, current()]]);
  const reader: SavedLimitsReader = { of: answer, held: answer };
  return startRig({ savedLimits: reader });
}

describe('the read slots of one person after a limit is saved', () => {
  it('lets the reads already running finish and holds new ones to a lowered limit', async () => {
    const row = { userConcurrency: 2 };
    rig = await rigWith(row);
    const first = [rig.http(), rig.http()];
    await rig.until(() => rig.data.inFlight === 2, 'two reads run');
    row.userConcurrency = 1;
    const later = rig.http();
    await rig.until(() => rig.personHolds().waiting === 1, 'the later read waits');
    rig.held.shift()?.answer();
    await rig.settle();
    expect(rig.data.started).toBe(2);
    rig.held.shift()?.answer();
    await rig.until(() => rig.data.started === 3, 'the later read starts once it is alone');
    await finishAll(rig, [...first, later]);
    expect((await Promise.all([...first, later])).map((answer) => answer.status)).toEqual([200, 200, 200]);
  });

  it('lets a new read start beside the running ones under a raised limit', async () => {
    const row = { userConcurrency: 1 };
    rig = await rigWith(row);
    const first = rig.http();
    await rig.until(() => rig.data.inFlight === 1, 'one read runs');
    row.userConcurrency = 3;
    const later = [rig.http(), rig.http()];
    await rig.until(() => rig.data.inFlight === 3, 'all three run');
    expect(rig.personHolds()).toEqual({ held: 3, waiting: 0 });
    await finishAll(rig, [first, ...later]);
  });
});
