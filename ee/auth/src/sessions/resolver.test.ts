import { describe, expect, it, vi } from 'vitest';
import { createRequestChecks } from '../request-proof/check.js';
import { createPreSessionValues } from '../request-proof/pre-session.js';
import { createSessionResolver } from './resolver.js';
import { newSessionToken } from './token.js';

const TOKEN = newSessionToken();
const PERSON = { id: '0192f000-0000-7000-8000-000000000001', displayName: 'Alice', role: 'investigator' as const };

const setUp = (person: typeof PERSON | null = PERSON) => {
  const lookup = vi.fn(() => Promise.resolve(person ?? undefined));
  const checks = createRequestChecks({ origin: 'https://nbx.example', preSession: createPreSessionValues() });
  const personNow = vi.fn(() => Promise.resolve(person ?? undefined));
  const resolver = createSessionResolver({ checks, store: { lookup, personNow } });
  return { lookup, personNow, current: resolver.current, resolve: (cookie: string | undefined) => resolver.resolve({ method: 'GET', cookie, origin: undefined }) };
};

describe('the person of a request with sessions', () => {
  it('is the one of the session cookie', async () => {
    const { lookup, resolve } = setUp();

    expect(await resolve(`other=1; __Host-nbx_session=${TOKEN}`)).toEqual(PERSON);
    expect(lookup.mock.calls).toEqual([[TOKEN]]);
  });

  it('is read again by ID, as the store holds them then, and is nobody when the store holds no active person', async () => {
    const found = setUp();
    const gone = setUp(null);

    expect(await found.current?.(PERSON.id)).toEqual(PERSON);
    expect(found.personNow.mock.calls).toEqual([[PERSON.id]]);
    expect(await gone.current?.(PERSON.id)).toBeUndefined();
    expect(found.lookup).not.toHaveBeenCalled();
  });

  it('is nobody when the store knows no live session', async () => {
    const { resolve } = setUp(null);

    expect(await resolve(`__Host-nbx_session=${TOKEN}`)).toBeUndefined();
  });

  it.each([
    ['no cookie', undefined],
    ['another cookie', 'theme=dark'],
    ['the cookie name of a cleartext installation', `nbx_session=${TOKEN}`],
    ['two session cookies', `__Host-nbx_session=${TOKEN}; __Host-nbx_session=${TOKEN}`],
    ['a malformed token', '__Host-nbx_session=short'],
  ])('is nobody, and nothing is looked up, with %s', async (_, cookie) => {
    const { lookup, resolve } = setUp();

    expect(await resolve(cookie)).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    ['no cookie', undefined, false],
    ['another cookie', 'theme=dark; nbx_pre=x', false],
    ['a session cookie of either name', `nbx_session=${TOKEN}`, true],
    ['a malformed token', '__Host-nbx_session=short', true],
    ['an empty value', 'theme=dark; nbx_session=', true],
    ['two session cookies', `__Host-nbx_session=${TOKEN}; __Host-nbx_session=${TOKEN}`, true],
  ])('says whether a request carries its credential: %s', (_, cookie, carries) => {
    const resolver = createSessionResolver({ checks: { sessionToken: () => undefined }, store: { lookup: vi.fn(), personNow: vi.fn() } });

    expect(resolver.carriesCredential?.({ cookie })).toBe(carries);
  });
});
