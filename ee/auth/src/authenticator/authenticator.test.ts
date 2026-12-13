import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openSecret, sealSecret, type SecretContext } from './secret-box.js';
import { readTotpKey } from './totp-key.js';
import { matchTotpStep, newTotpSecret, totpCode, totpStepAt } from './totp.js';

const KEY = randomBytes(32);
const CONTEXT: SecretContext = { use: 'credential', bound: ['person-1'] };
const RFC_SECRET = Buffer.from('12345678901234567890', 'ascii');

describe('the key of the authenticator secrets', () => {
  it('is the 32 bytes of the variable the setting names', () => {
    expect(readTotpKey('NBX_TOTP_KEY', { NBX_TOTP_KEY: KEY.toString('base64') })?.equals(KEY)).toBe(true);
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['short', randomBytes(31).toString('base64')],
    ['long', randomBytes(33).toString('base64')],
    ['hexadecimal', KEY.toString('hex')],
    ['followed by a line break', `${KEY.toString('base64')}\n`],
    ['not base64', `${'!'.repeat(43)}=`],
  ])('is refused when the variable is %s', (_, value) => {
    expect(readTotpKey('NBX_TOTP_KEY', { NBX_TOTP_KEY: value })).toBeUndefined();
  });
});

describe('a sealed secret', () => {
  it('opens with its key and context, and holds no copy of the secret', () => {
    const secret = newTotpSecret();
    const sealed = sealSecret(KEY, secret, CONTEXT);

    expect(secret).toHaveLength(20);
    expect(sealed.includes(secret)).toBe(false);
    expect(openSecret(KEY, sealed, CONTEXT)?.equals(secret)).toBe(true);
    expect(sealSecret(KEY, secret, CONTEXT).equals(sealed)).toBe(false);
  });

  it('is refused when altered anywhere, cut, moved, used for something else or opened with another key', () => {
    const sealed = sealSecret(KEY, newTotpSecret(), CONTEXT);

    for (let index = 0; index < sealed.length; index += 1) {
      const altered = Buffer.from(sealed);
      altered.writeUInt8(altered.readUInt8(index) ^ 1, index);
      expect(openSecret(KEY, altered, CONTEXT)).toBeUndefined();
    }
    for (const cut of [sealed.subarray(0, 29), sealed.subarray(0, sealed.length - 1), Buffer.alloc(0)]) expect(openSecret(KEY, cut, CONTEXT)).toBeUndefined();
    expect(openSecret(KEY, sealed, { use: 'credential', bound: ['person-2'] })).toBeUndefined();
    expect(openSecret(KEY, sealed, { use: 'enrolment', bound: ['person-1'] })).toBeUndefined();
    expect(openSecret(KEY, sealed, { use: 'credential', bound: ['person-1', ''] })).toBeUndefined();
    expect(openSecret(randomBytes(32), sealed, CONTEXT)).toBeUndefined();
  });
});

describe('a time-based code', () => {
  // RFC 6238 appendix B, SHA-1, the last six digits of each value
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1111111111, '050471'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ])('at %i seconds is %s, leading zeros kept', (seconds, code) => {
    expect(totpCode(RFC_SECRET, totpStepAt(new Date(seconds * 1000)))).toBe(code);
  });

  it('matches in its own step and one either side, and says which step it is of', () => {
    const at = new Date(1_234_567_890_000);
    const step = totpStepAt(at);

    for (const offset of [-1, 0, 1]) expect(matchTotpStep(RFC_SECRET, totpCode(RFC_SECRET, step + offset), at)).toBe(step + offset);
    for (const offset of [-2, 2]) expect(matchTotpStep(RFC_SECRET, totpCode(RFC_SECRET, step + offset), at)).toBeUndefined();
  });

  it('moves its window exactly at the boundary of a step', () => {
    const code = totpCode(RFC_SECRET, 100);

    expect(matchTotpStep(RFC_SECRET, code, new Date(102 * 30_000 - 1))).toBe(100);
    expect(matchTotpStep(RFC_SECRET, code, new Date(102 * 30_000))).toBeUndefined();
    expect(matchTotpStep(RFC_SECRET, code, new Date(99 * 30_000))).toBe(100);
    expect(matchTotpStep(RFC_SECRET, code, new Date(99 * 30_000 - 1))).toBeUndefined();
  });

  it.each(['', '00592', '0059240', ' 005924', '00592a', '5924'])('refuses %j', (text) => {
    expect(matchTotpStep(RFC_SECRET, text, new Date(1_234_567_890_000))).toBeUndefined();
  });
});
