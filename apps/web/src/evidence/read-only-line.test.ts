import { describe, expect, it } from 'vitest';
import { readOnlyLine, readOnlyText } from './read-only-line.js';

describe('what the evidence panel says of the source access', () => {
  it.each([
    ['a source never tested', null, 'Source read-only: not verified'],
    ['a source whose read-only check was not verified, as a Community Neo4j reports', { readOnlyCheck: 'not-verified' as const, loginCanWrite: null }, 'Source read-only: not verified'],
    ['a login whose privileges were inspected', { readOnlyCheck: 'privileges-inspected' as const, loginCanWrite: false }, 'Source is read-only · privileges inspected'],
    ['a login checked by a write probe that was rolled back', { readOnlyCheck: 'write-probe' as const, loginCanWrite: false }, 'Source is read-only · write probe, rolled back'],
    ['a check that left no verdict on the login', { readOnlyCheck: 'privileges-inspected' as const, loginCanWrite: null }, 'Source read-only: not verified'],
    ['a login that can write', { readOnlyCheck: 'privileges-inspected' as const, loginCanWrite: true }, 'Source login can write'],
  ])('says the state of %s', (_name, test, text) => {
    expect(readOnlyText(test)).toBe(text);
  });

  it('never says the source is read-only without a check that showed it', () => {
    expect(readOnlyText(null)).not.toMatch(/is read-only/);
    expect(readOnlyText({ readOnlyCheck: 'not-verified', loginCanWrite: null })).not.toMatch(/is read-only/);
  });

  it('leads with the selected relationship, and keeps the state', () => {
    expect(readOnlyLine({ readOnlyCheck: 'privileges-inspected', loginCanWrite: false }, true)).toBe('Selected relationship · source is read-only · privileges inspected');
    expect(readOnlyLine(null, true)).toBe('Selected relationship · source read-only: not verified');
    expect(readOnlyLine(null, false)).toBe('Source read-only: not verified');
  });
});
