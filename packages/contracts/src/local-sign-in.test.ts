import { describe, expect, it } from 'vitest';
import { localLoginRequestSchema, localMfaRequestSchema } from './local-sign-in.js';

const takes = (body: unknown): boolean => localLoginRequestSchema.safeParse(body).success;

describe('the password step request', () => {
  it('takes a name and a password at their limits, whatever characters the name has', () => {
    expect(takes({ name: 'n'.repeat(254), password: 'p'.repeat(128) })).toBe(true);
    expect(takes({ name: 'not a sign-in name!', password: 'x' })).toBe(true);
    // two code units each, counted as one; decomposed letters are counted once composed
    expect(takes({ name: 'ada', password: '\u{1F511}'.repeat(128) })).toBe(true);
    expect(takes({ name: 'ada', password: 'e\u0301'.repeat(128) })).toBe(true);
  });

  it('refuses what is missing, unknown or too long', () => {
    for (const body of [{}, { name: 'ada' }, { password: 'x' }, { name: '', password: 'x' }, { name: 'ada', password: '' }, { name: 'n'.repeat(255), password: 'x' }, { name: 'ada', password: 'p'.repeat(129) }, { name: 'ada', password: 'x', role: 'administrator' }, { name: 1, password: 'x' }]) {
      expect(takes(body), JSON.stringify(body).slice(0, 60)).toBe(false);
    }
  });
});

describe('the code step request', () => {
  it('takes a challenge and a short text, whatever the code is', () => {
    const challenge = 'A'.repeat(43);
    for (const code of ['012345', '12345', 'abcdef', '']) expect(localMfaRequestSchema.safeParse({ challenge, code }).success, code).toBe(true);
    for (const body of [{ challenge }, { code: '012345' }, { challenge: challenge.slice(1), code: '012345' }, { challenge, code: '1'.repeat(33) }, { challenge, code: '012345', name: 'ada' }]) {
      expect(localMfaRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});
