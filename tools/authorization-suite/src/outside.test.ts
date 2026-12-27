import { describe, expect, it } from 'vitest';
import { OUTSIDE, outputOfRun } from './outside.ts';

describe('what is kept of the output of a run', () => {
  it('holds a line that marks a failure however much is printed after it, though it arrives in pieces and the other stream writes between them', () => {
    const kept = outputOfRun(1_000);
    const [out, err] = [kept.stream(), kept.stream()];
    out(`before\n${OUTSIDE.slice(0, 4)}`);
    err('a warning\n');
    out(`${OUTSIDE.slice(4)}the teardown failed\n`);
    for (let line = 0; line < 100; line += 1) out(`${'x'.repeat(100)}\n`);
    const { end, marked } = kept.closed();
    expect(end).toHaveLength(1_000);
    expect(end).not.toContain('the teardown failed');
    expect(marked).toEqual([`${OUTSIDE}the teardown failed`]);
  });

  it('holds a marking line the run ended without finishing', () => {
    const kept = outputOfRun();
    kept.stream()(`${OUTSIDE}cut short`);
    expect(kept.closed().marked).toEqual([`${OUTSIDE}cut short`]);
  });
});
