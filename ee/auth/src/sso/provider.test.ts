import { describe, expect, it } from 'vitest';
import { createOidcProvider, providerFailureCodeOf, providerOutcomeOf } from './provider.js';

const ISSUER = 'https://id.example.test';
const settings = { issuer: ISSUER, clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };
const metadata = { issuer: ISSUER, authorization_endpoint: `${ISSUER}/auth?tenant=a`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` };
const start = { redirectUri: 'https://nbx.example/v1/auth/oidc/callback', state: 'state-1', nonce: 'nonce-1', verifier: 'v'.repeat(43) };

const providerAnswering = (answer: () => Promise<Response>, more: { readonly scopes?: readonly string[] } = {}) => createOidcProvider({ settings: { ...settings, ...more }, clientSecret: 'synthetic-secret', fetch: answer });

const discovering = (changes: Record<string, unknown> = {}, more: { readonly scopes?: readonly string[] } = {}) => providerAnswering(async () => Response.json({ ...metadata, ...changes }), more);

describe('the address a sign-in starts at', () => {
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
