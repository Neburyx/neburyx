import { createHash } from 'node:crypto';
import { ANONYMOUS_ACTOR_ID, type AuditEvent, type SignInAnswer } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createPendingSignIns, type PendingSignIns } from './pending.js';
import { createOidcProvider, type OidcProvider } from './provider.js';
import { createSsoRoutes } from './routes.js';
import { createSignOutPasses, readSignOutValue, type SignOutPasses } from './sign-out.js';
import type { SessionStore } from '../sessions/store.js';
import { createMemorySignInThrottle, type SignInThrottle } from '../sign-in-limits/throttle.js';

const TRACE = 'trace-1';
const noRedemption = { redeem: async () => Promise.reject(new Error('no callback in these cases')), endSessionUrl: async () => undefined };

const unlimited: Pick<SignInThrottle, 'admit'> = { admit: async () => ({ admitted: true }) };
const limited = (perAddress: number, total: number) => createMemorySignInThrottle({ perName: 1, perAddress, total }, () => undefined);

function routes({ provider, limit, origin = 'https://nbx.example', throttle = unlimited, pending: given, issueFor, record }: { readonly issueFor?: SessionStore['issueFor']; readonly record?: () => Promise<void>; readonly provider?: OidcProvider; readonly limit?: number; readonly origin?: string; readonly throttle?: Pick<SignInThrottle, 'admit'>; readonly pending?: PendingSignIns } = {}) {
  const events: AuditEvent[] = [];
  const asked: string[] = [];
  const logged: unknown[] = [];
  const kept: Parameters<PendingSignIns['add']>[] = [];
  const store = given ?? createPendingSignIns(limit === undefined ? {} : { limit });
  let sessionsAsked = 0;
  const pending: PendingSignIns = {
    ...store,
    add: async (...entry) => {
      const added = await store.add(...entry);
      if (added) kept.push(entry);
      return added;
    },
  };
  const [login, callback] = createSsoRoutes({
    publicOrigin: origin,
    signOutPasses: createSignOutPasses({ https: origin.startsWith('https:') }),
    roles: undefined,
    groupsClaim: undefined,
    provider: provider ?? {
      ...noRedemption,
      authorizationUrl: async ({ redirectUri, state }) => {
        asked.push(redirectUri);
        return `https://id.example.test/auth?state=${state}`;
      },
    },
    pending,
    throttle,
    sessions: {
      issueFor:
        issueFor ??
        (async () => {
          sessionsAsked += 1;
          return undefined;
        }),
    },
    newId: () => '0192f000-0000-7000-8000-000000000009',
    durableAudit: () =>
      issueFor === undefined
        ? undefined
        : {
            record: async (event) => {
              events.push(event);
              await record?.();
            },
          },
    audit: () => ({
      record: async (event) => {
        events.push(event);
        await record?.();
      },
    }),
    logger: () => ({ warn: (fields, message) => logged.push([fields, message]) }),
  });
  if (login === undefined || callback === undefined) throw new Error('no sign-in routes');
  /** Each start is of a browser of its own unless it is told which one. */
  let browsers = 0;
  const start = (clientAddress = '192.0.2.1', browser = `browser-${(browsers += 1)}`): Promise<SignInAnswer> =>
    login.handler({ method: 'POST', headers: { cookie: `${origin.startsWith('https:') ? '__Host-' : ''}nbx_pre=${browser}` }, traceId: TRACE, body: {}, clientAddress });
  const comeBack = (state: string, cookie: string) => callback.handler({ method: 'GET', headers: { cookie: `__Host-nbx_oidc=${cookie}` }, traceId: TRACE, query: { state, code: 'synthetic-code' } });
  return { start, comeBack, events, asked, kept, logged, sessionsAsked: () => sessionsAsked };
}

describe('starting a sign-in', () => {
  it('answers the address to go to and binds the sign-in to this browser for ten minutes', async () => {
    const { start, events, asked } = routes();

    const answer = await start();

    expect(answer.body).toEqual({ outcome: 'redirect', authorizationUrl: expect.stringContaining('https://id.example.test/auth?state=') });
    expect(answer.cookies).toEqual([{ name: '__Host-nbx_oidc', value: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAgeSeconds: 600 }]);
    expect(asked).toEqual(['https://nbx.example/v1/auth/oidc/callback']);
    expect(events).toEqual([]);
  });

  it('keeps exactly what the address and the cookie were made from', async () => {
    const issuer = 'https://id.example.test';
    const provider = createOidcProvider({
      settings: { issuer, clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' },
      clientSecret: 'synthetic-secret',
      fetch: async () => Response.json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` }),
    });
    const { start, kept } = routes({ provider });

    const answer = await start();

    const body = answer.body as { authorizationUrl: string };
    const sent = new URL(body.authorizationUrl).searchParams;
    const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');
    const [[state, signIn] = []] = kept;
    expect(kept).toHaveLength(1);
    expect(state).toBe(sent.get('state'));
    expect(signIn?.nonce).toBe(sent.get('nonce'));
    expect(sha256(signIn?.verifier ?? '')).toBe(sent.get('code_challenge'));
    expect(signIn?.bindingHash).toBe(sha256(answer.cookies?.[0]?.value ?? ''));
    expect(signIn?.returnPath).toBe('/');
  });

  it('uses a cookie without the host prefix over http on this machine', async () => {
    const answer = await routes({ origin: 'http://localhost:8080' }).start();

    expect(answer.cookies).toEqual([expect.objectContaining({ name: 'nbx_oidc', secure: false, sameSite: 'lax' })]);
  });

  it('makes a new binding for each start', async () => {
    const { start } = routes();

    const [first, second] = await Promise.all([start(), start()]);

    expect(first.cookies?.[0]?.value).not.toBe(second.cookies?.[0]?.value);
  });

  it('says busy, asks nothing of the provider and sets no cookie, when it holds as many as it may', async () => {
    const { start, events, asked, kept } = routes({ limit: 1 });
    await start();

    const answer = await start();

    expect(answer).toEqual({ body: { outcome: 'busy', traceId: TRACE } });
    expect(asked).toHaveLength(1);
    expect(kept).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it('keeps no more than it may when starts are made at once', async () => {
    const { start } = routes({ limit: 3 });

    const answers = await Promise.all(Array.from({ length: 8 }, () => start()));

    expect(answers.filter((answer) => answer.cookies !== undefined)).toHaveLength(3);
  });

  it('says why the provider gave no address, records it once and keeps nothing', async () => {
    const { start, events, kept, logged } = routes({
      limit: 1,
      provider: {
        ...noRedemption,
        authorizationUrl: async () => {
          throw Object.assign(new Error('synthetic-marker-secret'), { code: 'OIDC_ENDPOINT_REFUSED' });
        },
      },
    });

    const first = await start();
    const second = await start();

    expect(first).toEqual({ body: { outcome: 'failed', traceId: TRACE } });
    expect(second).toEqual(first);
    expect(events).toEqual(Array.from({ length: 2 }, () => ({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'auth.signin', result: 'failed', traceId: TRACE })));
    expect(kept).toEqual([]);
    expect(logged).toContainEqual([{ event: 'identity.provider_failed', outcome: 'failed', code: 'OIDC_ENDPOINT_REFUSED', traceId: TRACE }, expect.any(String)]);
    expect(JSON.stringify([events, logged])).not.toContain('synthetic-marker-secret');
  });
});

describe('the limits on starting a sign-in', () => {
  const refusalOf = (limit: 'client' | 'total') => ({ code: 'RATE_LIMITED', retryAfterMs: expect.any(Number), reason: limit === 'total' ? 'busy' : undefined });

  it('refuses a flood from one address before anything is asked or kept, and leaves another address able to start', async () => {
    const { start, asked, kept, events } = routes({ throttle: limited(3, 100) });
    for (let made = 0; made < 3; made += 1) await start('192.0.2.1');

    for (let made = 0; made < 20; made += 1) await expect(start('192.0.2.1')).rejects.toMatchObject(refusalOf('client'));
    const other = await start('192.0.2.2');

    expect(other.body).toMatchObject({ outcome: 'redirect' });
    expect(asked).toHaveLength(4);
    expect(kept).toHaveLength(4);
    expect(events).toEqual([]);
  });

  it('says busy when everybody together is over the limit', async () => {
    const { start, asked } = routes({ throttle: limited(3, 2) });
    await start('192.0.2.1');
    await start('192.0.2.2');

    await expect(start('192.0.2.3')).rejects.toMatchObject(refusalOf('total'));
    expect(asked).toHaveLength(2);
  });
});

describe('a callback that holds no live sign-in', () => {
  /** A provider that fails the test if a callback reaches it. */
  function watched() {
    const redeemed: unknown[] = [];
    const provider: OidcProvider = {
      endSessionUrl: async () => undefined,
      authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
      redeem: async (given) => {
        redeemed.push(given);
        throw new Error('synthetic refusal');
      },
    };
    return { provider, redeemed };
  }
  const started = async (start: ReturnType<typeof routes>['start']) => {
    const answer = await start();
    const state = new URL((answer.body as { authorizationUrl: string }).authorizationUrl).searchParams.get('state') ?? '';
    return { state, cookie: answer.cookies?.[0]?.value ?? '' };
  };

  it.each(['unknown', 'used', 'expired'] as const)('refuses an %s state with one audit event, asking the provider nothing and writing nothing', async (kind) => {
    let at = 0;
    const { provider, redeemed } = watched();
    const { start, comeBack, events, sessionsAsked } = routes({ provider, pending: createPendingSignIns({ now: () => at }) });
    const sent = await started(start);
    if (kind === 'used') await comeBack(sent.state, sent.cookie);
    if (kind === 'expired') at += 10 * 60_000;
    const before = { redeemed: redeemed.length, events: events.length };

    const answer = await comeBack(kind === 'unknown' ? 'a-state-nobody-was-given' : sent.state, sent.cookie);

    expect(answer.redirect).toBe(`/signin?outcome=failed&traceId=${TRACE}`);
    expect(redeemed).toHaveLength(before.redeemed);
    expect(sessionsAsked()).toBe(0);
    expect(events.slice(before.events)).toEqual([{ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'auth.signin', result: 'failed', traceId: TRACE }]);
  });
});

describe('a second start while the first return is being answered', () => {
  const ONE_BROWSER = 'one-browser';
  const stateOf = (answer: SignInAnswer) => new URL((answer.body as { authorizationUrl: string }).authorizationUrl).searchParams.get('state') ?? '';
  const valueOf = (answer: SignInAnswer) => answer.cookies?.[0]?.value ?? '';
  const gate = () => {
    let release = () => undefined as void;
    const open = new Promise<void>((resolve) => (release = resolve));
    return { open, release: () => release() };
  };
  const failure = { actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'auth.signin', result: 'failed', traceId: TRACE };

  it.each(['the code is being exchanged', 'its success is being recorded'])('gives the first no session and drops no cookie when the second starts while %s', async (moment) => {
    const paused = gate();
    let waiting = 0;
    const pause = async () => {
      waiting += 1;
      if (waiting === 1) await paused.open;
    };
    const provider: OidcProvider = {
      endSessionUrl: async () => undefined,
      authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
      redeem: async () => {
        if (moment === 'the code is being exchanged') await pause();
        return { iss: 'https://id.example.test', sub: 'person-1', aud: 'neburyx', iat: 0, exp: 0 };
      },
    };
    let token: string | undefined = 'not asked';
    const { start, comeBack, events } = routes({
      provider,
      ...(moment === 'its success is being recorded' ? { record: pause } : {}),
      issueFor: async (write, check) => {
        const client = { query: async () => ({ rows: [{ id: '0192f000-0000-7000-8000-000000000009', role: null }] }) };
        await write(client as never);
        token = (await check?.(client as never, {} as never, 'synthetic-session')) ? 'synthetic-session' : undefined;
        return token;
      },
    });
    const first = await start('192.0.2.1', ONE_BROWSER);

    const answering = comeBack(stateOf(first), valueOf(first));
    await vi.waitFor(() => expect(waiting).toBe(1));
    await start('192.0.2.1', ONE_BROWSER);
    paused.release();
    const answer = await answering;

    expect(token).toBeUndefined();
    expect(answer.redirect).toBe(`/signin?outcome=failed&traceId=${TRACE}`);
    expect(answer.cookies).toBeUndefined();
    expect(events.at(-1)).toEqual(failure);
  });

  /** A store that accepts what the callback writes and then holds its commit until released. */
  function committing() {
    const commit = gate();
    let claimed = false;
    const issueFor: SessionStore['issueFor'] = async (write, check) => {
      const client = { query: async () => ({ rows: [{ id: '0192f000-0000-7000-8000-000000000009', role: null }] }) };
      await write(client as never);
      if (!(await check?.(client as never, {} as never, 'synthetic-session'))) return undefined;
      claimed = true;
      await commit.open;
      return 'synthetic-session';
    };
    const provider: OidcProvider = {
      endSessionUrl: async () => undefined,
      authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
      redeem: async () => ({ iss: 'https://id.example.test', sub: 'person-1', aud: 'neburyx', iat: 0, exp: 0 }),
    };
    return { issueFor, provider, release: commit.release, claimed: () => claimed };
  }

  it('lets the first complete when the second starts during its commit: the second waits, and the first’s answer touches no binding cookie', async () => {
    const { issueFor, provider, release, claimed } = committing();
    const { start, comeBack } = routes({ provider, issueFor });
    const first = await start('192.0.2.1', ONE_BROWSER);
    const answering = comeBack(stateOf(first), valueOf(first));
    await vi.waitFor(() => expect(claimed()).toBe(true));
    let started = false;

    const second = start('192.0.2.1', ONE_BROWSER).then((answer) => {
      started = true;
      return answer;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toBe(false);
    release();

    expect((await answering).cookies).toEqual([expect.objectContaining({ value: 'synthetic-session' })]);
    expect((await second).body).toMatchObject({ outcome: 'redirect' });
  });

  it('answers busy when the first commit does not end in time, and gives the first no cookie', async () => {
    const { issueFor, provider, release, claimed } = committing();
    const { start, comeBack } = routes({ provider, issueFor, pending: createPendingSignIns({ commitWaitMs: 10 }) });
    const first = await start('192.0.2.1', ONE_BROWSER);
    const answering = comeBack(stateOf(first), valueOf(first));
    await vi.waitFor(() => expect(claimed()).toBe(true));

    const second = await start('192.0.2.1', ONE_BROWSER);
    release();

    expect(second).toEqual({ body: { outcome: 'busy', traceId: TRACE } });
    expect(await answering).toEqual({ redirect: `/signin?outcome=failed&traceId=${TRACE}` });
  });

  it('refuses the first callback when it is served after the second start, and drops no cookie', async () => {
    const redeemed: string[] = [];
    const { start, comeBack } = routes({
      provider: {
        endSessionUrl: async () => undefined,
        authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
        redeem: async ({ state }) => {
          redeemed.push(state);
          throw new Error('synthetic refusal');
        },
      },
    });
    const first = await start('192.0.2.1', ONE_BROWSER);
    const second = await start('192.0.2.1', ONE_BROWSER);

    // the request left the browser before the second cookie arrived, so it still holds the first
    const late = await comeBack(stateOf(first), valueOf(first));

    expect(late).toEqual({ redirect: `/signin?outcome=failed&traceId=${TRACE}` });
    expect(redeemed).toEqual([]);
    await comeBack(stateOf(second), valueOf(second));
    expect(redeemed).toEqual([stateOf(second)]);
  });

  it('has no answer that touches a binding cookie, so answers arriving out of order undo nothing', async () => {
    const provider: OidcProvider = {
      endSessionUrl: async () => undefined,
      authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
      redeem: async () => ({ iss: 'https://id.example.test', sub: 'person-1', aud: 'neburyx', iat: 0, exp: 0 }),
    };
    const { start, comeBack } = routes({ provider, issueFor: async () => 'synthetic-session' });
    const first = await start('192.0.2.1', ONE_BROWSER);
    const succeeded = await comeBack(stateOf(first), valueOf(first));
    const refused = await comeBack(stateOf(first), valueOf(first));
    const second = await start('192.0.2.1', ONE_BROWSER);

    // either earlier answer may reach the browser after the second start's: neither names the cookie that start set
    for (const answer of [succeeded, refused]) expect((answer.cookies ?? []).map((cookie) => cookie.name)).not.toContain(second.cookies?.[0]?.name);
    expect((await comeBack(stateOf(second), valueOf(second))).redirect).toBe('/');
  });

  it('links two starts made before the browser held any binding cookie: the first, already coming back, loses to the second', async () => {
    const redeeming = gate();
    let redemptions = 0;
    const { start, comeBack } = routes({
      provider: {
        endSessionUrl: async () => undefined,
        authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
        redeem: async () => {
          redemptions += 1;
          await redeeming.open;
          return { iss: 'https://id.example.test', sub: 'person-1', aud: 'neburyx', iat: 0, exp: 0 };
        },
      },
      issueFor: async (write, check) => {
        const client = { query: async () => ({ rows: [{ id: '0192f000-0000-7000-8000-000000000009', role: null }] }) };
        await write(client as never);
        return (await check?.(client as never, {} as never, 'synthetic-session')) ? 'synthetic-session' : undefined;
      },
    });
    const [first, second] = await Promise.all([start('192.0.2.1', ONE_BROWSER), start('192.0.2.1', ONE_BROWSER)]);
    const answers = [comeBack(stateOf(first), valueOf(first)), comeBack(stateOf(second), valueOf(second))];
    redeeming.release();

    const results = (await Promise.all(answers)).map((answer) => answer.redirect);

    // the one kept is the one added last; the other never reaches the provider or ends without a session
    expect(results.filter((redirect) => redirect === '/')).toHaveLength(1);
    expect(redemptions).toBeGreaterThanOrEqual(1);
  });
});

describe('a subject that cannot be stored as it is', () => {
  it('is refused with no row asked for and no session', async () => {
    const provider: OidcProvider = {
      endSessionUrl: async () => undefined,
      authorizationUrl: async ({ state }) => `https://id.example.test/auth?state=${state}`,
      redeem: async () => ({ iss: 'https://id.example.test', sub: 'person-\ud800', aud: 'neburyx', iat: 0, exp: 0 }),
    };
    const { start, comeBack, sessionsAsked } = routes({ provider });
    const started = await start();
    const state = new URL((started.body as { authorizationUrl: string }).authorizationUrl).searchParams.get('state') ?? '';

    const answer = await comeBack(state, started.cookies?.[0]?.value ?? '');

    expect(answer.redirect).toBe(`/signin?outcome=failed&traceId=${TRACE}`);
    expect(sessionsAsked()).toBe(0);
  });
});

describe('going on to sign out at the provider', () => {
  const END = 'https://id.example.test/end';
  const signOutRoute = (endSessionUrl: OidcProvider['endSessionUrl'], passes: SignOutPasses = createSignOutPasses({ https: true })) => {
    const logged: unknown[] = [];
    const [, , route] = createSsoRoutes({
      publicOrigin: 'https://nbx.example',
      signOutPasses: passes,
      roles: undefined,
      groupsClaim: undefined,
      provider: { ...noRedemption, authorizationUrl: async () => Promise.reject(new Error('no start in these cases')), endSessionUrl },
      pending: createPendingSignIns(),
      throttle: unlimited,
      sessions: { issueFor: async () => undefined },
      newId: () => '0192f000-0000-7000-8000-000000000009',
      durableAudit: () => undefined,
      audit: () => undefined,
      logger: () => ({ warn: (fields, message) => logged.push([fields, message]) }),
    });
    if (route === undefined) throw new Error('no sign-out route');
    const go = (cookie?: string, site?: string): Promise<SignInAnswer> =>
      route.handler({ method: 'GET', headers: { ...(cookie === undefined ? {} : { cookie }), ...(site === undefined ? {} : { 'sec-fetch-site': site }) }, traceId: TRACE, clientAddress: '192.0.2.1' });
    return { go, passes, logged };
  };
  const held = (passes: SignOutPasses): string => {
    const { name, value } = passes.issue();
    return `${name}=${value}`;
  };
  const cleared = [{ name: '__Host-nbx_oidc_out', value: '', path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAgeSeconds: 0 }];

  it('sends the browser that has just signed out to the provider, to come back to the sign-in page', async () => {
    const asked: string[] = [];
    const { go, passes } = signOutRoute(async ({ postLogoutRedirectUri }) => {
      asked.push(postLogoutRedirectUri);
      return END;
    });

    expect(await go(held(passes), 'same-origin')).toEqual({ redirect: END, cookies: cleared });
    expect(asked).toEqual(['https://nbx.example/signin']);
  });

  it('asks nothing of the provider without a value, with a used one or with a made-up one', async () => {
    let calls = 0;
    const { go, passes } = signOutRoute(async () => {
      calls += 1;
      return END;
    });
    const value = held(passes);
    await go(value);

    expect(await go()).toEqual({ redirect: '/signin' });
    expect(await go(value)).toEqual({ redirect: '/signin', cookies: cleared });
    expect(await go(`__Host-nbx_oidc_out=${'a'.repeat(43)}`)).toEqual({ redirect: '/signin', cookies: cleared });
    expect(calls).toBe(1);
  });

  it.each(['cross-site', 'same-site'])('leaves the value good and goes to the sign-in page on a %s navigation', async (site) => {
    const { go, passes } = signOutRoute(async () => END);
    const value = held(passes);

    expect(await go(value, site)).toEqual({ redirect: '/signin' });
    expect(await go(value, 'same-origin')).toMatchObject({ redirect: END });
  });

  it('goes to the sign-in page where the provider offers no such address', async () => {
    const { go, passes } = signOutRoute(async () => undefined);

    expect(await go(held(passes))).toEqual({ redirect: '/signin', cookies: cleared });
  });

  it('goes to the sign-in page, and says so in the log, where the provider cannot be asked', async () => {
    const { go, passes, logged } = signOutRoute(async () => Promise.reject(Object.assign(new Error('no answer'), { name: 'TimeoutError' })));

    expect(await go(held(passes))).toEqual({ redirect: '/signin', cookies: cleared });
    expect(logged).toEqual([[{ event: 'identity.provider_failed', outcome: 'timeout', code: 'UNKNOWN', traceId: TRACE }, 'the identity provider could not be reached to sign out there']]);
  });
});
