import { describe, expect, it } from 'vitest';
import { clearedSignOutCookie, createSignOutPasses, readSignOutValue } from './sign-out.js';

describe('the value a sign-out gives the browser', () => {
  it('is in a strict cookie of one minute that the next request of this origin brings', () => {
    const issued = createSignOutPasses({ https: true }).issue();

    expect(issued).toEqual({ name: '__Host-nbx_oidc_out', value: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAgeSeconds: 60 });
    expect(readSignOutValue(`other=1; ${issued.name}=${issued.value}`, true)).toBe(issued.value);
    expect(clearedSignOutCookie(true)).toEqual({ ...issued, value: '', maxAgeSeconds: 0 });
  });

  it('has no host prefix over http on this machine', () => {
    expect(createSignOutPasses({ https: false }).issue()).toMatchObject({ name: 'nbx_oidc_out', secure: false });
  });

  it('is good once', () => {
    const passes = createSignOutPasses({ https: true });
    const { value } = passes.issue();

    expect([passes.take(value), passes.take(value), passes.take('a'.repeat(43))]).toEqual([true, false, false]);
  });

  it('is good for one minute', () => {
    let at = 0;
    const passes = createSignOutPasses({ https: true, now: () => at });
    const [early, late] = [passes.issue().value, passes.issue().value];

    at = 59_999;
    expect(passes.take(early)).toBe(true);
    at = 60_000;
    expect(passes.take(late)).toBe(false);
  });

  it('gives way, the oldest first, when as many are held as may be', () => {
    const passes = createSignOutPasses({ https: true, limit: 2 });
    const [first, second, third] = [passes.issue().value, passes.issue().value, passes.issue().value];

    expect([passes.take(first), passes.take(second), passes.take(third)]).toEqual([false, true, true]);
  });
});
