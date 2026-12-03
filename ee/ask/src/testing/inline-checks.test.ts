import { describe, expect, it } from 'vitest';
import type { HeavyCheck } from '@neburyx-kit/grounded-answers';
import { inlineChecks } from './assistant-rig.js';

describe('the check runner of the test rig', () => {
  it('runs a check in place every time, however long the last run took, so that a loaded machine starts no worker thread', async () => {
    let inlineRuns = 0;
    const slow: HeavyCheck<number, number> = {
      name: 'slow-check',
      inline: (input) => {
        inlineRuns += 1;
        const until = performance.now() + 60;
        while (performance.now() < until) { /* hold the thread past the real runner's threshold */ }
        return input;
      },
      // a worker that loaded this would fail: nothing is exported under this name
      module: { url: new URL('./inline-checks.test.ts', import.meta.url).href, exportName: 'noSuchCheck' },
      parse: (value) => (typeof value === 'number' ? value : undefined),
    };
    const runner = inlineChecks();
    for (const input of [1, 2, 3]) expect(await runner.run(slow, input, { timeoutMs: 5_000 })).toEqual({ status: 'done', value: input });
    expect(inlineRuns).toBe(3);
  });
});
