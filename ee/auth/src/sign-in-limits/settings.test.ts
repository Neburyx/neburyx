import { describe, expect, it } from 'vitest';
import { parseThrottlingSettings } from './settings.js';

describe('the settings of lockout and limits', () => {
  it('are ten failures, 15 minutes, five a minute and 300 overall when nothing is written', () => {
    expect(parseThrottlingSettings(undefined, undefined)).toEqual({ ok: true, lockout: { attempts: 10, minutes: 15 }, limits: { perName: 5, perAddress: 5, total: 300 } });
  });

  it('takes each at both of its bounds', () => {
    expect(parseThrottlingSettings({ attempts: 3, minutes: 1 }, { per_name: 1, per_address: 1, total: 10 })).toMatchObject({ ok: true });
    expect(parseThrottlingSettings({ attempts: 100, minutes: 1440 }, { per_name: 100, per_address: 1000, total: 10_000 })).toMatchObject({ ok: true });
  });

  it.each([
    [{ attempts: 2 }, undefined, 'auth.lockout.attempts'],
    [{ attempts: 101 }, undefined, 'auth.lockout.attempts'],
    [{ minutes: 0 }, undefined, 'auth.lockout.minutes'],
    [{ minutes: 1441 }, undefined, 'auth.lockout.minutes'],
    [{ minutes: 1.5 }, undefined, 'auth.lockout.minutes'],
    [{ tries: 5 }, undefined, 'auth.lockout'],
    [undefined, { per_name: 0 }, 'auth.sign_in_limits.per_name'],
    [undefined, { per_name: 101 }, 'auth.sign_in_limits.per_name'],
    [undefined, { per_address: 1001 }, 'auth.sign_in_limits.per_address'],
    [undefined, { total: 9 }, 'auth.sign_in_limits.total'],
    [undefined, { total: '300' }, 'auth.sign_in_limits.total'],
    [undefined, 5, 'auth.sign_in_limits'],
  ])('refuses %j and %j, naming the key', (lockout, limits, key) => {
    expect(parseThrottlingSettings(lockout, limits)).toEqual({ ok: false, keys: [key] });
  });
});
