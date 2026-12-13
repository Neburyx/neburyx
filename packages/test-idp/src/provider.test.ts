import { randomBytes, createHash } from 'node:crypto';
import { request } from 'node:http';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { testBrowser } from './browser.js';
import { devOptions, runDevIdp } from './cli.js';
import type { Fault } from './faults.js';
import { startTestIdp, type TestIdp } from './provider.js';
import { TEST_GROUPS, TEST_USERS } from './users.js';

const APP = 'http://localhost:5173';
const CALLBACK = `${APP}/v1/auth/oidc/callback`;
const running: TestIdp[] = [];
const subjectAt = (index: number): string => TEST_USERS[index]?.subject ?? '';
const SOMEONE = subjectAt(0);

afterEach(async () => {
  await Promise.all(running.splice(0).map((idp) => idp.stop()));
});

async function start(): Promise<TestIdp> {
  const idp = await startTestIdp({ redirectUris: [CALLBACK], postLogoutRedirectUris: [`${APP}/`] });
  running.push(idp);
  return idp;
}

function field(body: unknown, name: string): string {
  const value: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, name) : undefined;
  if (typeof value !== 'string') throw new Error(`no text field ${name}`);
  return value;
}

async function discovery(idp: TestIdp) {
  const response = await fetch(`${idp.issuer}/.well-known/openid-configuration`);
  const document: unknown = await response.json();
  return {
    issuer: field(document, 'issuer'),
    authorization_endpoint: field(document, 'authorization_endpoint'),
    token_endpoint: field(document, 'token_endpoint'),
    jwks_uri: field(document, 'jwks_uri'),
    end_session_endpoint: field(document, 'end_session_endpoint'),
  };
}

async function authorize(idp: TestIdp, subject: string | null, extra: Record<string, string> = {}) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const nonce = randomBytes(16).toString('base64url');
  const address = new URL((await discovery(idp)).authorization_endpoint);
  address.search = new URLSearchParams({
    client_id: idp.clientId,
    redirect_uri: CALLBACK,
    response_type: 'code',
    scope: 'openid profile email',
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...extra,
  }).toString();
  const browser = testBrowser(idp.issuer);
  const returned = new URL(await browser.signIn(address.href, subject));
  return { browser, returned, state, nonce, verifier };
}

async function exchange(idp: TestIdp, code: string, verifier: string, signal?: AbortSignal): Promise<Response> {
  return fetch((await discovery(idp)).token_endpoint, {
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`${idp.clientId}:${idp.clientSecret}`).toString('base64')}` },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, code_verifier: verifier }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** A sign-in followed by the checks a client makes; it throws on the first that fails. */
async function signedIn(idp: TestIdp, subject: string) {
  const { returned, state, nonce, verifier } = await authorize(idp, subject);
  expect(returned.searchParams.get('state')).toBe(state);
  const response = await exchange(idp, returned.searchParams.get('code') ?? '', verifier);
  expect(response.status).toBe(200);
  const idToken = field(await response.json(), 'id_token');
  const keys = createRemoteJWKSet(new URL((await discovery(idp)).jwks_uri));
  const { payload } = await jwtVerify(idToken, keys, { issuer: idp.issuer, audience: idp.clientId });
  if (payload.nonce !== nonce) throw new Error('nonce');
  return payload;
}

describe('the test identity provider', () => {
  it('listens on the loopback address and says where its keys are', async () => {
    const idp = await start();
    expect(idp.issuer).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const found = await discovery(idp);
    expect(found.issuer).toBe(idp.issuer);
    expect((await fetch(found.jwks_uri)).status).toBe(200);
  });

  it.each(TEST_USERS.map((user) => [user.subject, user] as const))('signs in %s with their own claims', async (subject, user) => {
    const idp = await start();
    expect(await signedIn(idp, subject)).toMatchObject({ sub: subject, name: user.name, email: user.email, groups: user.groups, aud: idp.clientId });
  });

  it('has a person in each mapped group, one in two and one in none, all at a reserved domain', () => {
    const groups = TEST_USERS.map((user) => user.groups);
    for (const group of Object.values(TEST_GROUPS)) expect(groups).toContainEqual([group]);
    expect(groups.filter((held) => held.length === 2)).toHaveLength(1);
    expect(groups.filter((held) => held.length === 0)).toHaveLength(1);
    expect(TEST_USERS.every((user) => user.email.endsWith('@example.test'))).toBe(true);
  });

  it('refuses a sign-in without PKCE', async () => {
    const idp = await start();
    const { returned } = await authorize(idp, SOMEONE, { code_challenge: '', code_challenge_method: '' });
    expect(returned.searchParams.get('error')).toBe('invalid_request');
    expect(returned.searchParams.get('code')).toBeNull();
  });

  it('sends a cancelled sign-in back as access_denied', async () => {
    const idp = await start();
    const { returned, state } = await authorize(idp, null);
    expect(`${returned.origin}${returned.pathname}`).toBe(CALLBACK);
    expect(returned.searchParams.get('error')).toBe('access_denied');
    expect(returned.searchParams.get('state')).toBe(state);
  });

  it.each<[Fault, RegExp]>([
    ['wrong-issuer', /"iss"/],
    ['wrong-audience', /"aud"/],
    ['wrong-nonce', /nonce/],
    ['unpublished-key', /signature/],
    ['expired', /"exp"/],
  ])('gives exactly the fault %s, once', async (fault, reason) => {
    const idp = await start();
    idp.failNext(fault);
    await expect(signedIn(idp, SOMEONE)).rejects.toThrow(reason);
    await expect(signedIn(idp, SOMEONE)).resolves.toMatchObject({ sub: SOMEONE });
  });

  it('can leave the next exchange that would give a token unanswered, and only that one', async () => {
    const idp = await start();
    idp.failNext('silent-token');
    const { returned, verifier } = await authorize(idp, SOMEONE);
    const code = returned.searchParams.get('code') ?? '';
    expect((await exchange(idp, 'no-such-code', verifier)).status).toBe(400);
    await expect(exchange(idp, code, verifier, AbortSignal.timeout(300))).rejects.toMatchObject({ name: 'TimeoutError' });
    await expect(signedIn(idp, SOMEONE)).resolves.toBeDefined();
  });

  it('gives the port back when a start fails', async () => {
    const first = await startTestIdp({ redirectUris: [CALLBACK] });
    const port = Number(new URL(first.issuer).port);
    await first.stop();
    for (const options of [
      { redirectUris: ['ftp://localhost/callback'] },
      { redirectUris: [] },
      { redirectUris: [`${CALLBACK}#fragment`] },
      { redirectUris: [CALLBACK], postLogoutRedirectUris: [`${APP}/signin#`] },
    ]) {
      await expect(startTestIdp({ port, ...options }), JSON.stringify(options)).rejects.toThrow('redirect address');
    }
    const again = await startTestIdp({ port, redirectUris: [CALLBACK] });
    running.push(again);
    expect(again.issuer).toBe(first.issuer);
  });

  it.each<[string, RequestInit, number]>([
    ['a method other than GET and POST', { method: 'PUT' }, 405],
    ['no choice', { method: 'POST', body: new URLSearchParams() }, 400],
    ['a person who is not listed', { method: 'POST', body: new URLSearchParams({ user: 'someone.else' }) }, 400],
    ['a person and a cancel', { method: 'POST', body: new URLSearchParams({ user: SOMEONE, cancel: 'yes' }) }, 400],
    ['a form over the limit', { method: 'POST', body: new URLSearchParams({ user: 'x'.repeat(10_000) }) }, 400],
  ])('refuses a sign-in form with %s and completes nothing', async (_name, init, status) => {
    const idp = await start();
    const address = new URL((await discovery(idp)).authorization_endpoint);
    address.search = new URLSearchParams({ client_id: idp.clientId, redirect_uri: CALLBACK, response_type: 'code', scope: 'openid', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }).toString();
    const asked = await fetch(address, { redirect: 'manual' });
    const cookie = asked.headers.getSetCookie().map((header) => header.split(';', 1)[0]).join('; ');
    const page = new URL(asked.headers.get('location') ?? '', idp.issuer);
    const refused = await fetch(page, { ...init, redirect: 'manual', headers: { cookie } });
    expect(refused.status).toBe(status);
    expect(refused.headers.get('location')).toBeNull();
    const still = await fetch(page, { headers: { cookie } });
    expect(await still.text()).toContain('name="user"');
  });

  it('refuses a form that passes the limit while it is still arriving, and keeps the sign-in open', async () => {
    const idp = await start();
    const address = new URL((await discovery(idp)).authorization_endpoint);
    address.search = new URLSearchParams({ client_id: idp.clientId, redirect_uri: CALLBACK, response_type: 'code', scope: 'openid', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }).toString();
    const asked = await fetch(address, { redirect: 'manual' });
    const cookie = asked.headers.getSetCookie().map((header) => header.split(';', 1)[0]).join('; ');
    const page = new URL(asked.headers.get('location') ?? '', idp.issuer);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const sending = request(page, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      sending.on('error', reject);
      let parts = 0;
      const next = (): void => {
        if (parts === 8) return void sending.end();
        parts += 1;
        sending.write('x'.repeat(2000), () => setTimeout(next, 10));
      };
      next();
    });
    expect(status).toBe(400);
    expect(await (await fetch(page, { headers: { cookie } })).text()).toContain('name="user"');
  });

  it('is not said to have signed out by a browser that was left on the provider after confirming', async () => {
    const idp = await start();
    const { browser } = await authorize(idp, SOMEONE);
    const end = new URL((await discovery(idp)).end_session_endpoint);
    end.search = new URLSearchParams({ client_id: idp.clientId }).toString();
    await expect(browser.signOut(end.href)).rejects.toThrow('did not send the browser back');
  });

  it('ends its own session and returns to the registered address', async () => {
    const idp = await start();
    const { browser } = await authorize(idp, SOMEONE);
    const end = new URL((await discovery(idp)).end_session_endpoint);
    end.search = new URLSearchParams({ client_id: idp.clientId, post_logout_redirect_uri: `${APP}/` }).toString();
    expect(await browser.signOut(end.href)).toBe(`${APP}/`);
    const again = new URL((await discovery(idp)).authorization_endpoint);
    again.search = new URLSearchParams({ client_id: idp.clientId, redirect_uri: CALLBACK, response_type: 'code', scope: 'openid', prompt: 'none', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }).toString();
    expect(new URL(await browser.signIn(again.href, null)).searchParams.get('error')).toBe('login_required');
  });

  it('keeps a fault to the provider it was chosen on', async () => {
    const [first, second] = [await start(), await start()];
    first.failNext('wrong-nonce');
    await expect(signedIn(second, SOMEONE)).resolves.toBeDefined();
    await expect(signedIn(first, SOMEONE)).rejects.toThrow(/nonce/);
  });

  it('runs twice at once', async () => {
    const [first, second] = [await start(), await start()];
    expect(first.issuer).not.toBe(second.issuer);
    await expect(Promise.all([signedIn(first, SOMEONE), signedIn(second, subjectAt(1))])).resolves.toHaveLength(2);
  });
});

describe('the development command', () => {
  it('starts a provider and prints what an application needs to use it', async () => {
    let printed = '';
    const idp = await runDevIdp(['--port', '0'], (text) => (printed += text));
    running.push(idp);
    for (const part of [idp.issuer, idp.clientId, idp.clientSecret, CALLBACK, 'synthetic', ...TEST_USERS.map((user) => user.name)]) expect(printed).toContain(part);
    expect(printed).toContain(`${APP}/signin`);
    await expect(signedIn(idp, SOMEONE)).resolves.toMatchObject({ sub: SOMEONE });
    const { browser } = await authorize(idp, SOMEONE);
    const end = new URL((await discovery(idp)).end_session_endpoint);
    end.search = new URLSearchParams({ client_id: idp.clientId, post_logout_redirect_uri: `${APP}/signin` }).toString();
    await expect(browser.signOut(end.href)).resolves.toBe(`${APP}/signin`);
  });

  it('registers the development servers, or the public address it is given', () => {
    expect(devOptions([]).port).toBe(9400);
    expect(devOptions([]).redirectUris).toContain(CALLBACK);
    expect(devOptions(['--port', '9500', '--public-url', 'http://localhost:7000/'])).toEqual({
      port: 9500,
      redirectUris: ['http://localhost:7000/v1/auth/oidc/callback'],
      postLogoutRedirectUris: ['http://localhost:7000/', 'http://localhost:7000/signin'],
    });
    expect(() => devOptions(['--port', 'x'])).toThrow('--port');
    for (const address of ['ftp://app.example.test', 'http://user:secret-value@localhost:7000', 'http://localhost:7000/path', 'http://localhost:7000/?q=secret-value', 'nothing']) {
      expect(() => devOptions(['--public-url', address]), address).toThrow(/^--public-url takes/);
    }
    expect(() => devOptions(['--host', '0.0.0.0'])).toThrow();
  });
});
