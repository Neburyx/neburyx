import { describe, expect, it } from 'vitest';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { carryRevealPermit, hasRevealPermit, isRevealPermitted, permittedToReveal } from './reveal-permit.js';

const permitted = permittedToReveal(LOCAL_PRINCIPAL, 'demo', 'v1');

describe('the permit of a recorded reveal', () => {
  it('covers one source under one policy version, and no copy of the person', () => {
    expect([isRevealPermitted(permitted, 'demo', 'v1'), isRevealPermitted(permitted, 'second', 'v1'), isRevealPermitted(permitted, 'demo', 'v2')]).toEqual([true, false, false]);
    expect([hasRevealPermit(LOCAL_PRINCIPAL), hasRevealPermit({ ...permitted })]).toEqual([false, false]);
  });

  it('goes with a new reading of the same person and never to another person', () => {
    expect(isRevealPermitted(carryRevealPermit(permitted, { ...LOCAL_PRINCIPAL }), 'demo', 'v1')).toBe(true);
    expect(hasRevealPermit(carryRevealPermit(permitted, { ...LOCAL_PRINCIPAL, id: '0192f000-0000-7000-8000-0000000000aa' }))).toBe(false);
  });
});
