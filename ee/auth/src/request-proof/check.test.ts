import { describe, expect, it } from 'vitest';
import { newSessionToken } from '../sessions/token.js';
import { createRequestChecks, type RequestFacts } from './check.js';
import { clearedCookie, setCookie } from './cookies.js';
import { createPreSessionValues } from './pre-session.js';
import { proofOf } from './proof.js';

const ORIGIN = 'https://nbx.example.test';
const TOKEN = newSessionToken();
const preSession = createPreSessionValues();
const PRE = preSession.issue();
const checks = createRequestChecks({ origin: ORIGIN, preSession });

const signedIn = (over: Partial<RequestFacts> = {}): RequestFacts => ({ method: 'POST', cookie: `__Host-nbx_session=${TOKEN}`, origin: ORIGIN, fetchSite: 'same-origin', proof: proofOf('session', TOKEN), ...over });
const before = (over: Partial<RequestFacts> = {}): RequestFacts => ({ method: 'POST', cookie: `__Host-nbx_pre=${PRE}`, origin: ORIGIN, fetchSite: 'same-origin', proof: proofOf('preSession', PRE), ...over });

describe('the security cookies', () => {
  it('are host-bound, HttpOnly and SameSite=Strict over https, and cleared with the same attributes', () => {
    expect(setCookie('session', 'v', true)).toEqual({ name: '__Host-nbx_session', value: 'v', path: '/', httpOnly: true, sameSite: 'strict', secure: true });
    expect(setCookie('preSession', 'v', false)).toEqual({ name: 'nbx_pre', value: 'v', path: '/', httpOnly: true, sameSite: 'strict', secure: false });
    expect(clearedCookie('session', true)).toEqual({ name: '__Host-nbx_session', value: '', path: '/', httpOnly: true, sameSite: 'strict', secure: true, maxAgeSeconds: 0 });
  });
});

describe('a request under a session cookie', () => {
  it('is allowed with the public origin and the proof', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(checks.allowsSession(signedIn({ method }), false)).toBe(true);
    expect(checks.allowsSession(signedIn({ fetchSite: undefined }), false)).toBe(true);
  });

  it.each([
    ['no origin', { origin: undefined }],
    ['the origin null', { origin: 'null' }],
    ['another scheme', { origin: 'http://nbx.example.test' }],
    ['another host', { origin: 'https://nbx.example.test.evil.test' }],
    ['another port', { origin: `${ORIGIN}:8443` }],
    ['a sibling subdomain', { origin: 'https://other.example.test' }],
    ['the origin twice', { origin: `${ORIGIN}, ${ORIGIN}` }],
    ['the origin as a list', { origin: [ORIGIN] }],
    ['a same-site request', { fetchSite: 'same-site' }],
    ['a cross-site request', { fetchSite: 'cross-site' }],
    ['a joined fetch site', { fetchSite: 'same-origin, cross-site' }],
    ['a fetch site no browser sends', { fetchSite: 'elsewhere' }],
    ['no proof', { proof: undefined }],
    ['a wrong proof', { proof: proofOf('session', newSessionToken()) }],
    ['a short proof', { proof: proofOf('session', TOKEN).slice(1) }],
    ['the proof twice', { proof: `${proofOf('session', TOKEN)}, ${proofOf('session', TOKEN)}` }],
    ['the pre-session proof', { proof: proofOf('preSession', TOKEN) }],
    ['the token as the proof', { proof: TOKEN }],
  ] as const)('is refused with %s', (_, over) => {
    expect(checks.allowsSession(signedIn(over), false)).toBe(false);
  });

  it('asks no proof of an ordinary read, but refuses one another origin makes', () => {
    const navigation = signedIn({ method: 'GET', origin: undefined, fetchSite: undefined, proof: undefined });

    expect(checks.allowsSession(navigation, false)).toBe(true);
    expect(checks.allowsSession({ ...navigation, method: 'HEAD', fetchSite: 'none' }, false)).toBe(true);
    for (const over of [{ fetchSite: 'cross-site' }, { fetchSite: 'same-site' }, { origin: 'https://evil.test' }]) expect(checks.allowsSession({ ...navigation, ...over }, false)).toBe(false);
  });

  it('asks the proof of a read that changes something, under GET and HEAD', () => {
    for (const method of ['GET', 'HEAD']) {
      const read = signedIn({ method, origin: undefined, fetchSite: 'none', proof: undefined });
      expect(checks.allowsSession(read, true)).toBe(false);
      expect(checks.allowsSession({ ...read, proof: proofOf('session', TOKEN) }, true)).toBe(true);
    }
  });

  it('finds no session in a cookie sent twice, malformed or of another name, so there is nothing to check', () => {
    for (const cookie of [`__Host-nbx_session=${TOKEN}; __Host-nbx_session=${TOKEN}`, '__Host-nbx_session=short', `nbx_session=${TOKEN}`, `__Host-nbx_pre=${TOKEN}`, undefined]) {
      expect(checks.sessionToken(cookie)).toBeUndefined();
      expect(checks.allowsSession(signedIn({ cookie, proof: undefined }), false)).toBe(true);
    }
    expect(checks.sessionToken(`theme=dark; __Host-nbx_session=${TOKEN}; x=1`)).toBe(TOKEN);
  });

  it('reads the unprefixed cookie of a loopback installation', () => {
    const local = createRequestChecks({ origin: 'http://localhost:8080', preSession });

    expect(local.sessionToken(`nbx_session=${TOKEN}`)).toBe(TOKEN);
    expect(local.sessionToken(`__Host-nbx_session=${TOKEN}`)).toBeUndefined();
  });
});

describe('what renews a session', () => {
  it('is a request that shows the app is at work', () => {
    const bare = signedIn({ method: 'GET', origin: undefined, fetchSite: undefined, proof: undefined });

    expect(checks.showsActivity(bare)).toBe(false);
    expect(checks.showsActivity({ ...bare, fetchSite: 'none' })).toBe(false);
    for (const over of [{ origin: ORIGIN }, { fetchSite: 'same-origin' }, { proof: proofOf('session', TOKEN) }]) expect(checks.showsActivity({ ...bare, ...over })).toBe(true);
    expect(checks.showsActivity({ ...bare, origin: ORIGIN, cookie: undefined })).toBe(false);
  });
});

describe('a request before there is a session', () => {
  it('is allowed with the pre-session cookie, its proof and the public origin', () => {
    expect(checks.allowsPreSession(before())).toBe(true);
  });

  it.each([
    ['no cookie', { cookie: undefined }],
    ['the cookie twice', { cookie: `__Host-nbx_pre=${PRE}; __Host-nbx_pre=${PRE}` }],
    ['a session cookie instead', { cookie: `__Host-nbx_session=${TOKEN}`, proof: proofOf('session', TOKEN) }],
    ['a planted value', { cookie: '__Host-nbx_pre=planted', proof: proofOf('preSession', 'planted') }],
    ["a value of another server's key", { cookie: `__Host-nbx_pre=${createPreSessionValues().issue()}` }],
    ['the proof of another value', { proof: proofOf('preSession', preSession.issue()) }],
    ['a session proof of the same value', { proof: proofOf('session', PRE) }],
    ['no proof', { proof: undefined }],
    ['no origin', { origin: undefined }],
    ['another origin', { origin: 'https://evil.test' }],
  ] as const)('is refused with %s', (_, over) => {
    expect(checks.allowsPreSession(before(over))).toBe(false);
  });
});
