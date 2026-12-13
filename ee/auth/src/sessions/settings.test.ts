import { describe, expect, it } from 'vitest';
import { parseSessionSettings } from './settings.js';

const limitsOf = (input: unknown) => {
  const parsed = parseSessionSettings(input);
  return parsed.ok ? [parsed.limits.idleMs / 60_000, parsed.limits.absoluteMs / 3_600_000] : parsed.keys;
};

describe('the session settings', () => {
  it('are 30 minutes idle and 12 hours absolute unless set', () => {
    expect(limitsOf(undefined)).toEqual([30, 12]);
    expect(limitsOf({})).toEqual([30, 12]);
  });

  it('accept the bounds themselves', () => {
    expect(limitsOf({ idle_minutes: 5, absolute_hours: 1 })).toEqual([5, 1]);
    expect(limitsOf({ idle_minutes: 720, absolute_hours: 168 })).toEqual([720, 168]);
    expect(limitsOf({ idle_minutes: 120, absolute_hours: 2 })).toEqual([120, 2]);
  });

  it.each([
    [{ idle_minutes: 4 }, 'auth.session.idle_minutes'],
    [{ idle_minutes: 721, absolute_hours: 24 }, 'auth.session.idle_minutes'],
    [{ idle_minutes: 10.5 }, 'auth.session.idle_minutes'],
    [{ idle_minutes: '30' }, 'auth.session.idle_minutes'],
    [{ absolute_hours: 169 }, 'auth.session.absolute_hours'],
    [{ absolute_hours: 0 }, 'auth.session.absolute_hours'],
    [{ idle_minutes: 121, absolute_hours: 2 }, 'auth.session.absolute_hours'],
    [{ idle: 30 }, 'auth.session'],
    ['30m', 'auth.session'],
  ])('refuse %j and name the key only', (input, key) => {
    expect(limitsOf(input)).toEqual([key]);
  });
});
