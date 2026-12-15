import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { meResponseSchema, ssoLoginResponseSchema } from '@neburyx/contracts';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DEADLINE_MS, keycloakBrowser, keycloakClient, keycloakUser, startKeycloak, type KeycloakClient, type KeycloakRealm, type KeycloakUser } from '../testing/keycloak.js';
import { HOST, ORIGIN, useSignInRig } from '../testing/sign-in-rig.js';
import { exportDirectory, webRoot } from '../testing/start-api.js';

const CALLBACK = `${ORIGIN}/v1/auth/oidc/callback`;
const SIGNED_OUT = `${ORIGIN}/signin`;

const CLIENT = keycloakClient('neburyx');
const OTHER_CLIENT = keycloakClient('another-application');
const INES = keycloakUser('ines', 'neburyx-investigators', 'case-team');
const NORA = keycloakUser('nora', 'case-team');
const CONFIGURED: KeycloakRealm = { name: 'configured', clients: [CLIENT, OTHER_CLIENT], users: [INES, NORA] };
// the same client by name, and the same person by name, in a realm the installation was not given
const ELSEWHERE: KeycloakRealm = { name: 'elsewhere', clients: [keycloakClient(CLIENT.clientId)], users: [keycloakUser(INES.username, ...INES.groups)] };

const { mappingFile, running } = useSignInRig({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

let keycloak: Awaited<ReturnType<typeof startKeycloak>> | undefined;
beforeAll(async () => {
  keycloak = await startKeycloak([CONFIGURED, ELSEWHERE], { redirectUri: CALLBACK, postLogoutRedirectUri: SIGNED_OUT });
});
afterAll(async () => {
  try {
    await keycloak?.stop();
  } finally {
    for (const folder of [webRoot, exportDirectory]) rmSync(folder, { recursive: true, force: true });
  }
});

async function installation() {
  if (keycloak === undefined) throw new Error('the provider is used inside a test');
  const issuer = keycloak.issuer(CONFIGURED);
  const file = mappingFile('keycloak', {
    auth: { mode: 'sso', sso: { issuer, client_id: CLIENT.clientId, client_secret_env: 'OIDC_CLIENT_SECRET', roles: { investigator: ['neburyx-investigators'] } } },
    server: { public_url: ORIGIN },
  });
  return { api: await running(file, { env: { OIDC_CLIENT_SECRET: CLIENT.clientSecret } }), issuer, elsewhere: keycloak.issuer(ELSEWHERE) };
}

type Api = Awaited<ReturnType<typeof installation>>['api'];

const cookiesOf = (answer: LightMyRequestResponse): string[] => [answer.headers['set-cookie']].flat().filter((line): line is string => typeof line === 'string');
const pairOf = (answer: LightMyRequestResponse, name: string): string => cookiesOf(answer).find((line) => line.startsWith(`${name}=`))?.split(';', 1)[0] ?? '';

/** Starts a sign-in as the page does; gives the address of the provider and the presenting of what the provider sends back. */
async function start(api: Api) {
  const browser = await api.browser();
  const started = await browser.post('/v1/auth/oidc/login', {});
  const answer = ssoLoginResponseSchema.parse(started.json());
  if (answer.outcome !== 'redirect') throw new Error(`the sign-in did not start: ${answer.outcome}`);
  const present = (returned: string) => {
    const address = new URL(returned);
    expect(`${address.origin}${address.pathname}`).toBe(CALLBACK);
    return api.app().inject({ url: `${address.pathname}${address.search}`, headers: { host: HOST, cookie: pairOf(started, 'nbx_oidc'), 'sec-fetch-site': 'cross-site' } });
  };
  return { authorizationUrl: answer.authorizationUrl, present };
}

const me = (api: Api, cookie: string) => api.app().inject({ url: '/v1/me', headers: { host: HOST, cookie } });

/** Every membership the person has, with where its team came from. */
const teamsOf = (api: Api, userId: string) => api.sql('SELECT t.origin, t.name FROM team_members m JOIN teams t ON t.id = m.team_id WHERE m.user_id = $1 ORDER BY t.name', [userId]);

const discovered = async (issuer: string) =>
  z.object({ token_endpoint: z.string(), end_session_endpoint: z.string() }).parse(await (await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(DEADLINE_MS) })).json());

describe('single sign-on against Keycloak', () => {
  it('signs each person in as themselves, with the role and the teams of their groups', async () => {
    const { api, issuer } = await installation();
    const signedIn = async (user: KeycloakUser) => {
      const sent = await start(api);
      const answer = await sent.present(await keycloakBrowser(issuer).signIn(sent.authorizationUrl, user));
      const session = pairOf(answer, 'nbx_session');
      expect(session, String(answer.headers['location'])).not.toBe('');
      return meResponseSchema.parse((await me(api, session)).json()).principal;
    };

    const ines = await signedIn(INES);
    const nora = await signedIn(NORA);

    expect([ines.role, nora.role]).toEqual(['investigator', null]);
    expect(ines.id).not.toBe(nora.id);
    const people = await api.sql("SELECT id, issuer, subject FROM users WHERE issuer <> 'local' ORDER BY display_name");
    expect(people).toEqual([
      { id: ines.id, issuer, subject: INES.id },
      { id: nora.id, issuer, subject: NORA.id },
    ]);
    expect(await teamsOf(api, ines.id)).toEqual([
      { origin: 'sso', name: 'case-team' },
      { origin: 'sso', name: 'neburyx-investigators' },
    ]);
    expect(await teamsOf(api, nora.id)).toEqual([{ origin: 'sso', name: 'case-team' }]);
  });

  it('ends the session here, then at the provider, which returns to the sign-in page', async () => {
    const { api, issuer } = await installation();
    const atProvider = keycloakBrowser(issuer);
    const sent = await start(api);
    const session = pairOf(await sent.present(await atProvider.signIn(sent.authorizationUrl, INES)), 'nbx_session');
    const proof = String((await me(api, session)).headers['x-neburyx-proof']);
    // the provider holds a session of this browser: it sends it straight back with a new code
    const before = await atProvider.open((await start(api)).authorizationUrl);
    expect('away' in before && new URL(before.away).searchParams.get('code')).toBeTruthy();

    const out = await api.app().inject({ method: 'POST', url: '/v1/auth/logout', headers: { host: HOST, origin: ORIGIN, cookie: session, 'x-neburyx-proof': proof } });

    expect(out.statusCode, out.body).toBe(204);
    expect((await me(api, session)).statusCode).toBe(401);
    const away = await api.app().inject({ url: '/v1/auth/oidc/logout', headers: { host: HOST, cookie: pairOf(out, 'nbx_oidc_out'), 'sec-fetch-site': 'same-origin' } });
    expect(away.statusCode).toBe(303);
    const endSession = new URL(String(away.headers['location']));
    expect(`${endSession.origin}${endSession.pathname}`).toBe((await discovered(issuer)).end_session_endpoint);
    expect(Object.fromEntries(endSession.searchParams)).toEqual({ client_id: CLIENT.clientId, post_logout_redirect_uri: SIGNED_OUT });
    expect(await atProvider.signOut(endSession.href)).toBe(SIGNED_OUT);
    expect(await atProvider.open((await start(api)).authorizationUrl)).toEqual({ asksForPassword: true });
  });
});

/** Runs it, and gives what the application sent to a token endpoint meanwhile and how each was answered. */
async function watchingExchanges<T>(run: () => Promise<T>) {
  const send = globalThis.fetch;
  const exchanges: { readonly url: string; readonly status: number; readonly error: unknown }[] = [];
  const watch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const response = await send(input, init);
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/protocol/openid-connect/token')) exchanges.push({ url, status: response.status, error: z.object({ error: z.string().optional() }).parse(await response.clone().json()).error });
    return response;
  });
  try {
    return { result: await run(), exchanges };
  } finally {
    watch.mockRestore();
  }
}

/** Whether a grant made the same way is good where it was made: the same request with a proof key of the test's own, exchanged by the client it was made for. Gives the status of the answer. */
async function exchangedWhereMade(issuer: string, authorizationUrl: string, { clientId, clientSecret }: KeycloakClient, person: KeycloakUser): Promise<number> {
  const verifier = randomBytes(32).toString('base64url');
  const address = new URL(authorizationUrl);
  address.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
  const code = new URL(await keycloakBrowser(issuer).signIn(address.href, person)).searchParams.get('code') ?? '';
  const answer = await fetch((await discovered(issuer)).token_endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(DEADLINE_MS),
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, code_verifier: verifier, client_id: clientId, client_secret: clientSecret }),
  });
  await answer.body?.cancel();
  return answer.status;
}

describe('what comes from a realm or a client that is not configured', () => {
  /**
   * The callback is a whole one, of this sign-in and with a code, and nothing is made of it: no session, no person, and one failed sign-in recorded.
   * Gives what the application sent to a token endpoint over it.
   */
  async function refused(api: Api, sent: Awaited<ReturnType<typeof start>>, returned: URL, code: string) {
    expect(returned.searchParams.get('code')).toBeTruthy();
    expect(returned.searchParams.get('state')).toBe(new URL(sent.authorizationUrl).searchParams.get('state'));
    expect(returned.searchParams.get('error')).toBeNull();

    const { result: answer, exchanges } = await watchingExchanges(() => sent.present(returned.href));

    expect(pairOf(answer, 'nbx_session')).toBe('');
    const location = new URL(String(answer.headers['location']), ORIGIN);
    expect(location.pathname).toBe('/signin');
    const trace = location.searchParams.get('traceId');
    const logged = api
      .logged()
      .split('\n')
      .filter((line) => line.includes('identity.sign_in_failed'))
      .map((line) => z.object({ traceId: z.string(), stage: z.string(), code: z.string() }).parse(JSON.parse(line)));
    expect(logged).toEqual([{ traceId: trace, stage: 'provider', code }]);
    // the event is queued, so it may be written after the answer
    await vi.waitFor(async () => expect((await api.app().inject({ url: '/readyz', headers: { host: HOST } })).json()).toMatchObject({ audit: { queued: 0 } }), { timeout: 10_000 });
    expect(await api.sql("SELECT result, trace_id FROM audit_events WHERE action = 'auth.signin'")).toEqual([{ result: 'failed', trace_id: trace }]);
    expect(await api.sessions()).toEqual([]);
    // the one account every installation starts with is no person of a provider
    expect(await api.sql("SELECT id FROM users WHERE issuer <> 'local'")).toEqual([]);
    return exchanges;
  }

  const [stranger] = ELSEWHERE.users;
  const [strangerClient] = ELSEWHERE.clients;
  if (stranger === undefined || strangerClient === undefined) throw new Error('the other realm has a person and a client');

  /** The configured realm was asked to exchange the code, and said the grant is not one of its client's. */
  const refusedAtTheExchange = async (issuer: string) => [{ url: (await discovered(issuer)).token_endpoint, status: 400, error: 'invalid_grant' }];

  it('makes no session of a callback that names another realm, and exchanges nothing', async () => {
    const { api, issuer, elsewhere } = await installation();
    const sent = await start(api);
    const atElsewhere = sent.authorizationUrl.replace(issuer, elsewhere);

    const returned = new URL(await keycloakBrowser(elsewhere).signIn(atElsewhere, stranger));

    expect(returned.searchParams.get('iss')).toBe(elsewhere);
    expect(await refused(api, sent, returned, 'OAUTH_INVALID_RESPONSE')).toEqual([]);
    expect(await exchangedWhereMade(elsewhere, atElsewhere, strangerClient, stranger)).toBe(200);
  });

  it('makes no session of a code of another realm claimed to be from the configured one', async () => {
    const { api, issuer, elsewhere } = await installation();
    const sent = await start(api);
    const atElsewhere = sent.authorizationUrl.replace(issuer, elsewhere);

    const returned = new URL(await keycloakBrowser(elsewhere).signIn(atElsewhere, stranger));
    returned.searchParams.set('iss', issuer);

    expect(await refused(api, sent, returned, 'OAUTH_RESPONSE_BODY_ERROR')).toEqual(await refusedAtTheExchange(issuer));
    expect(await exchangedWhereMade(elsewhere, atElsewhere, strangerClient, stranger)).toBe(200);
  });

  it('makes no session of a code the provider gave to another client of the realm', async () => {
    const { api, issuer } = await installation();
    const sent = await start(api);
    const forOther = new URL(sent.authorizationUrl);
    forOther.searchParams.set('client_id', OTHER_CLIENT.clientId);

    const returned = new URL(await keycloakBrowser(issuer).signIn(forOther.href, INES));

    expect(await refused(api, sent, returned, 'OAUTH_RESPONSE_BODY_ERROR')).toEqual(await refusedAtTheExchange(issuer));
    expect(await exchangedWhereMade(issuer, forOther.href, OTHER_CLIENT, INES)).toBe(200);
  });
});
