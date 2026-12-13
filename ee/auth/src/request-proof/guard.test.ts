import { describe, expect, it, vi } from 'vitest';
import { createRequestChecks } from './check.js';
import { createRequestGuard } from './guard.js';
import { createPreSessionValues } from './pre-session.js';
import { proofOf } from './proof.js';

const ORIGIN = 'https://nbx.example';
const TOKEN = 'A'.repeat(43);

function guarded(renew: () => Promise<void> = async () => undefined) {
  const preSession = createPreSessionValues();
  const failed = vi.fn();
  const renewed = vi.fn(renew);
  const guard = createRequestGuard({ checks: createRequestChecks({ origin: ORIGIN, preSession }), preSession, https: true, store: { renew: renewed }, onRenewalFailure: failed });
  return { guard, preSession, renewed, failed };
}

const facts = (given: Partial<Parameters<ReturnType<typeof guarded>['guard']['accepted']>[0]> = {}) => ({ method: 'GET', cookie: `__Host-nbx_session=${TOKEN}`, origin: undefined, fetchSite: undefined, proof: undefined, host: 'nbx.example', secure: true, ...given });

describe('the guard of a request', () => {
  it('allows nothing over a connection that may not sign in', () => {
    const { guard, preSession } = guarded();
    const value = preSession.issue();

    expect(guard.allows(facts({ secure: false }), 'session', false)).toBe(false);
    expect(guard.allows(facts({ secure: false, method: 'POST', cookie: `__Host-nbx_pre=${value}`, origin: ORIGIN, proof: proofOf('preSession', value) }), 'preSession', true)).toBe(false);
    expect(guard.allowsNavigation(facts({ secure: false }))).toBe(false);
  });

  it('renews only a request with a session that another origin did not start and that shows the app at work', async () => {
    const { guard, renewed } = guarded();

    for (const request of [facts(), facts({ cookie: undefined, origin: ORIGIN }), facts({ origin: 'https://evil.example', proof: proofOf('session', TOKEN) }), facts({ fetchSite: 'cross-site', proof: proofOf('session', TOKEN) })]) await guard.accepted(request);
    expect(renewed).not.toHaveBeenCalled();
    await guard.accepted(facts({ fetchSite: 'same-origin' }));
    expect(renewed.mock.calls).toEqual([[TOKEN]]);
  });

  it('tells of a renewal that failed and lets the request go on', async () => {
    const { guard, failed } = guarded(() => Promise.reject(new Error('down')));

    await expect(guard.accepted(facts({ origin: ORIGIN }))).resolves.toBeUndefined();
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('gives a proof only for a well-formed session cookie', () => {
    const { guard } = guarded();

    expect(guard.sessionProof(`__Host-nbx_session=${TOKEN}`)).toBe(proofOf('session', TOKEN));
    for (const cookie of [undefined, `nbx_session=${TOKEN}`, '__Host-nbx_session=short', `__Host-nbx_session=${TOKEN}; __Host-nbx_session=${TOKEN}`]) expect(guard.sessionProof(cookie), String(cookie)).toBeUndefined();
  });

  it('keeps a pre-session cookie this process made, and replaces any other', () => {
    const { guard } = guarded();

    const first = guard.preSession(undefined);
    const value = first.cookie?.value ?? '';
    expect([first.cookie?.name, first.proof]).toEqual(['__Host-nbx_pre', proofOf('preSession', value)]);
    expect(guard.preSession(`__Host-nbx_pre=${value}`)).toEqual({ cookie: undefined, proof: first.proof });
    const other = createPreSessionValues().issue();
    expect(guard.preSession(`__Host-nbx_pre=${other}`).cookie?.value).not.toBe(other);
  });
});
