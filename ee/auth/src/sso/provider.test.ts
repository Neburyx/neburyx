import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { createOidcProvider, providerFailureCodeOf, providerOutcomeOf } from './provider.js';

const ISSUER = 'https://id.example.test';
const settings = { issuer: ISSUER, clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };
const metadata = { issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth?tenant=a`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` };
const start = { redirectUri: 'https://nbx.example/v1/auth/oidc/callback', state: 'state-1', nonce: 'nonce-1', verifier: 'v'.repeat(43) };

const providerAnswering = (answer: () => Promise<Response>, more: { readonly scopes?: readonly string[] } = {}) => createOidcProvider({ settings: { ...settings, ...more }, clientSecret: 'synthetic-secret', fetch: answer });

const discovering = (changes: Record<string, unknown> = {}, more: { readonly scopes?: readonly string[] } = {}) => providerAnswering(async () => Response.json({ ...metadata, ...changes }), more);

describe('the address a sign-in starts at', () => {
  it('is not built where the setting is the address of the metadata and names another issuer than it', async () => {
    const provider = createOidcProvider({ settings: { ...settings, issuer: `${ISSUER}/.well-known/openid-configuration` }, clientSecret: 'synthetic-secret', fetch: async () => Response.json(metadata) });

    await expect(provider.authorizationUrl(start).then(() => undefined, providerFailureCodeOf)).resolves.toBe('OIDC_ISSUER_REFUSED');
  });

  it('is not built where the provider’s issuer is the same address written another way', async () => {
    await expect(discovering({ issuer: `${ISSUER}/` }).authorizationUrl(start).then(() => undefined, providerFailureCodeOf)).resolves.toBe('OIDC_ISSUER_REFUSED');
  });

  it.each([
    ['one string that holds a method’s name', 'client_secret_basic'],
    ['a list that holds something else than names', ['client_secret_basic', 7]],
    ['neither way of sending a secret', ['private_key_jwt', 'none']],
    ['an empty list', []],
  ])('is not built where the ways a secret may be sent are %s', async (_, methods) => {
    await expect(discovering({ token_endpoint_auth_methods_supported: methods }).authorizationUrl(start).then(() => undefined, providerFailureCodeOf)).resolves.toBe('OIDC_CLIENT_AUTH_REFUSED');
  });

  it('reads no more of an answer than its limit', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (controller) => { sent += 64 * 1024; controller.enqueue(new Uint8Array(64 * 1024)); } });
    const provider = providerAnswering(async () => new Response(endless, { status: 200, headers: { 'content-type': 'application/json' } }));

    await expect(provider.authorizationUrl(start).then(() => undefined, providerFailureCodeOf)).resolves.toBe('OIDC_RESPONSE_REFUSED');
    expect(sent).toBeLessThan(2 * 1024 * 1024);
  });

  it('asks for the code flow with PKCE and keeps the query the provider gave', async () => {
    const address = new URL(await discovering().authorizationUrl(start));

    expect(`${address.origin}${address.pathname}`).toBe(`${ISSUER}/auth`);
    expect(Object.fromEntries(address.searchParams)).toMatchObject({ tenant: 'a', response_type: 'code', client_id: 'neburyx', redirect_uri: start.redirectUri, state: 'state-1', nonce: 'nonce-1', code_challenge_method: 'S256', scope: 'openid profile email' });
    expect(address.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(address.href).not.toContain(start.verifier);
  });

  it('adds the listed scopes to the three it always asks for, none twice', async () => {
    const address = new URL(await discovering({}, { scopes: ['groups', 'openid', 'offline_access', 'groups'] }).authorizationUrl(start));

    expect(address.searchParams.get('scope')).toBe('openid profile email groups offline_access');
  });

  it.each([
    ['a sign-in address over cleartext', { authorization_endpoint: 'http://id.example.test/auth' }],
    ['a token address with a user name', { token_endpoint: 'https://who@id.example.test/token' }],
    ['no key address', { jwks_uri: undefined }],
    ['another issuer', { issuer: 'https://other.example.test' }],
  ])('is not built from a provider that names %s', async (_, changes) => {
    await expect(discovering(changes).authorizationUrl(start)).rejects.toThrow();
  });

  it('looks the provider up again after a failure, and then only once', async () => {
    let calls = 0;
    const provider = providerAnswering(async () => {
      calls += 1;
      return calls === 1 ? new Response('down', { status: 503 }) : Response.json(metadata);
    });

    await expect(provider.authorizationUrl(start)).rejects.toThrow();
    await provider.authorizationUrl(start);
    await provider.authorizationUrl(start);

    expect(calls).toBe(2);
  });

  it('tells a provider that did not answer in time from one that failed', async () => {
    const timedOut = await providerAnswering(async () => Promise.reject(new DOMException('too slow', 'TimeoutError'))).authorizationUrl(start).then(() => undefined, providerOutcomeOf);
    const failed = await providerAnswering(async () => new Response('no', { status: 500 })).authorizationUrl(start).then(() => undefined, providerOutcomeOf);

    expect([timedOut, failed]).toEqual(['timeout', 'failed']);
  });

  it('counts a body cut short by the time limit as a timeout', async () => {
    const stalled = new ReadableStream({ start: (controller) => controller.error(new DOMException('too slow', 'TimeoutError')) });
    const provider = providerAnswering(async () => new Response(stalled, { status: 200, headers: { 'content-type': 'application/json' } }));

    await expect(provider.authorizationUrl(start).then(() => undefined, providerOutcomeOf)).resolves.toBe('timeout');
  });

  it('gives a fixed code for the log, from the error or what caused it', async () => {
    const codeOf = (provider: ReturnType<typeof providerAnswering>) => provider.authorizationUrl(start).then(() => undefined, providerFailureCodeOf);
    const refused = providerAnswering(async () => Promise.reject(new TypeError('fetch failed', { cause: Object.assign(new Error('to id.example.test'), { code: 'ECONNREFUSED' }) })));

    await expect(codeOf(refused)).resolves.toBe('ECONNREFUSED');
    await expect(codeOf(discovering({ token_endpoint: 'http://id.example.test/token' }))).resolves.toBe('OIDC_ENDPOINT_REFUSED');
    await expect(codeOf(discovering({ issuer: 'https://other.example.test' }))).resolves.toBe('OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED');
    expect(providerFailureCodeOf(Object.assign(new Error('synthetic-marker-secret'), { code: 'not a code: synthetic-marker-secret' }))).toBe('UNKNOWN');
  });
});

const { privateKey, publicKey } = await generateKeyPair('RS256');
const published = { ...(await exportJWK(publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };

/** A provider whose token is issued and ends so many seconds from now. */
async function redeeming({ issued = 0, ends = 600 }: { readonly issued?: number; readonly ends?: number }, keys: (signal: AbortSignal | undefined) => Promise<Response> = async () => Response.json({ keys: [published] }), advertised: Record<string, unknown> = {}, sent: { authorization: string | undefined; body: string }[] = []) {
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ nonce: 'nonce-1' })
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer(ISSUER)
    .setAudience('neburyx')
    .setSubject('subject-1')
    .setIssuedAt(now + issued)
    .setExpirationTime(now + ends)
    .sign(privateKey);
  const provider = createOidcProvider({
    settings,
    clientSecret: 'synthetic-secret',
    fetch: async (url, options) => {
      if (url.endsWith('/token')) {
        sent.push({ authorization: new Headers(options.headers).get('authorization') ?? undefined, body: String(options.body) });
        return Response.json({ access_token: 'synthetic', token_type: 'bearer', id_token: token });
      }
      if (url.endsWith('/jwks')) return keys(options.signal ?? undefined);
      return Response.json({ ...metadata, ...advertised });
    },
  });
  return provider.redeem({ redirectUri: start.redirectUri, returned: new URLSearchParams({ code: 'code-1', state: 'state-1' }), state: 'state-1', nonce: 'nonce-1', verifier: start.verifier });
}

describe('the ID token’s times, with 60 seconds of clock difference', () => {
  it.each([
    ['expired by half a minute', { issued: -600, ends: -30 }],
    ['issued half a minute from now', { issued: 30 }],
  ])('accepts one %s', async (_, times) => {
    await expect(redeeming(times)).resolves.toMatchObject({ sub: 'subject-1' });
  });

  it.each([
    ['expired a minute and a half ago', { issued: -600, ends: -90 }],
    ['issued a minute and a half from now', { issued: 90 }],
  ])('refuses one %s', async (_, times) => {
    await expect(redeeming(times)).rejects.toThrow();
  });
});

describe('the provider’s keys', () => {
  it('that do not arrive within five seconds end the sign-in as timed out', async () => {
    const silent = (signal: AbortSignal | undefined) => new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason as Error)));
    const started = Date.now();

    await expect(redeeming({}, silent).then(() => undefined, providerOutcomeOf)).resolves.toBe('timeout');
    expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
  }, 15_000);
});

describe('how the client secret is sent', () => {
  it.each([
    ['says nothing', {}, 'basic'],
    ['names both', { token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'] }, 'basic'],
    ['names the form alone', { token_endpoint_auth_methods_supported: ['client_secret_post'] }, 'post'],
  ])('is as the provider takes it, where it %s', async (_, advertised, way) => {
    const sent: { authorization: string | undefined; body: string }[] = [];

    await redeeming({}, undefined, advertised, sent);

    expect(sent).toHaveLength(1);
    expect(sent[0]?.authorization?.startsWith('Basic ') ?? false).toBe(way === 'basic');
    expect(new URLSearchParams(sent[0]?.body).has('client_secret')).toBe(way === 'post');
  });
});

describe('the address a sign-out at the provider goes to', () => {
  const back = { postLogoutRedirectUri: 'https://nbx.example/signin' };

  it('names this client and the return address, and no token', async () => {
    const address = new URL((await discovering({ end_session_endpoint: `${ISSUER}/end` }).endSessionUrl(back)) ?? '');

    expect(`${address.origin}${address.pathname}`).toBe(`${ISSUER}/end`);
    expect(Object.fromEntries(address.searchParams)).toEqual({ client_id: 'neburyx', post_logout_redirect_uri: back.postLogoutRedirectUri });
  });

  it.each([
    ['none', {}],
    ['one over cleartext', { end_session_endpoint: 'http://id.example.test/end' }],
    ['one with a user name', { end_session_endpoint: 'https://who@id.example.test/end' }],
  ])('is none where the provider names %s', async (_, more) => {
    await expect(discovering(more).endSessionUrl(back)).resolves.toBeUndefined();
  });
});
