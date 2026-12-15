import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { meResponseSchema, ssoLoginResponseSchema } from '@neburyx/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { rows } from '../testing/database.js';
import { keycloakBrowser, keycloakClient, keycloakUser, startKeycloak, type KeycloakRealm } from '../testing/keycloak.js';
import { fetchTrusting, makePrivateCa, type PrivateCa } from '../testing/private-ca.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { call, freePort, installApp, isReady, pairOf } from '../testing/installed-app.js';
import { exportDirectory, webRoot } from '../testing/start-api.js';

const CLIENT = keycloakClient('neburyx');
const INES = keycloakUser('ines', 'neburyx-investigators');
const REALM: KeycloakRealm = { name: 'private', clients: [CLIENT], users: [INES] };
const CALLBACK_PATH = '/v1/auth/oidc/callback';

let ca: PrivateCa;
let keycloak: Awaited<ReturnType<typeof startKeycloak>> | undefined;
let postgres: TestPostgres | undefined;
let port: number;
const folder = mkdtempSync(join(tmpdir(), 'private-ca-test-'));
const stoppers: Array<() => Promise<void>> = [];

beforeAll(async () => {
  ca = makePrivateCa();
  port = await freePort();
  keycloak = await startKeycloak([REALM], { redirectUri: `http://localhost:${port}${CALLBACK_PATH}`, postLogoutRedirectUri: `http://localhost:${port}/signin`, certificate: ca.server });
  postgres = await startPostgres();
});
/** Each application is ended with its case: the next one is started on the same address. */
let ending = false;
/** Which case is running: work that began in an earlier one finds the number changed and starts nothing. */
let current = 0;
beforeEach(() => {
  ending = false;
  current += 1;
});
afterEach(async () => {
  // a case that timed out in its set-up starts nothing afterwards; one that did not end its application keeps it registered for the end of the file
  ending = true;
  for (const stop of [...stoppers].reverse()) {
    await stop();
    stoppers.splice(stoppers.indexOf(stop), 1);
  }
});
afterAll(async () => {
  // each is attempted whatever the others do
  const steps: Array<() => unknown> = [...stoppers.splice(0).reverse(), () => keycloak?.stop(), () => postgres?.stop(), () => ca?.remove(), ...[webRoot, dirname(exportDirectory), folder].map((path) => () => rmSync(path, { recursive: true, force: true }))];
  const failed: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failed.push(error);
    }
  }
  if (failed.length > 0) throw new AggregateError(failed, 'the test left something behind');
});

/** The installed application as an operator runs it, with the authority named or not. */
async function installation(trusting: boolean) {
  if (postgres === undefined || keycloak === undefined) throw new Error('the installation is made inside a test');
  const mine = current;
  const database = await postgres.newDatabase();
  const file = join(folder, `mapping-${trusting ? 'trusting' : 'plain'}.yaml`);
  writeFileSync(file, stringify({ sources: [], auth: { mode: 'sso', sso: { issuer: keycloak.issuer(REALM), client_id: CLIENT.clientId, client_secret_env: 'OIDC_CLIENT_SECRET', roles: { investigator: ['neburyx-investigators'] } } }, server: { public_url: `http://localhost:${port}` } }));
  const owner = { register: (stop: () => Promise<void>) => void stoppers.push(stop), mayStart: () => !ending && mine === current };
  return installApp({ folder, port, database, mappingFile: file, environment: { OIDC_CLIENT_SECRET: CLIENT.clientSecret, ...(trusting ? { NODE_EXTRA_CA_CERTS: ca.authorityFile } : {}) }, owner });
}

type Running = Awaited<ReturnType<typeof installation>>;

/** Starts a sign-in as the page does, from a browser of its own. */
async function start(running: Running) {
  const facts = await call(`${running.origin}/v1/auth/sign-in`, { headers: { 'x-neburyx-proof-request': '1' } });
  const started = await call(`${running.origin}/v1/auth/oidc/login`, {
    method: 'POST',
    headers: { origin: running.origin, cookie: facts.headers.getSetCookie()[0]?.split(';', 1)[0] ?? '', 'x-neburyx-proof': facts.headers.get('x-neburyx-proof') ?? '', 'content-type': 'application/json' },
    body: '{}',
  });
  return { answer: ssoLoginResponseSchema.parse(JSON.parse(started.text)), binding: pairOf(started, 'nbx_oidc') };
}

/** What the provider sent back is presented to the application as the browser does: only if it is the application's own callback. */
function present(running: Running, returned: string, binding: string) {
  const address = new URL(returned);
  expect(`${address.origin}${address.pathname}`).toBe(`${running.origin}${CALLBACK_PATH}`);
  return call(`${running.origin}${address.pathname}${address.search}`, { headers: { cookie: binding, 'sec-fetch-site': 'cross-site' } });
}

describe('single sign-on against a provider whose certificate a private authority signed', () => {
  it('signs a person in when the application is started with the authority named in NODE_EXTRA_CA_CERTS', async () => {
    const running = await installation(true);
    const { answer, binding } = await start(running);
    if (answer.outcome !== 'redirect') throw new Error(`the sign-in did not start: ${answer.outcome}`);
    expect(new URL(answer.authorizationUrl).protocol).toBe('https:');

    // the browser of the person trusts the authority by itself: only the application's own trust is what the variable decides
    const returned = await keycloakBrowser(keycloak?.issuer(REALM) ?? '', fetchTrusting(ca.authority)).signIn(answer.authorizationUrl, INES);
    const arrived = await present(running, returned, binding);

    const session = pairOf(arrived, 'nbx_session');
    expect(session, String(arrived.headers.get('location'))).not.toBe('');
    const me = meResponseSchema.parse(JSON.parse((await call(`${running.origin}/v1/me`, { headers: { cookie: session } })).text));
    expect(me.principal.role).toBe('investigator');
  });

  it('refuses a sign-in with the error of the product, and stays up, when the application is started without it', async () => {
    const running = await installation(false);
    const { answer } = await start(running);

    expect(answer.outcome).toBe('failed');
    const trace = 'traceId' in answer ? answer.traceId : '';
    expect(trace).not.toBe('');
    // the line may come a moment after the answer
    const failure = await vi.waitFor(() => {
      const found = running.logged().filter((line) => line['traceId'] === trace);
      expect(found).toHaveLength(1);
      return found[0];
    }, { timeout: 10_000 });
    expect(failure).toMatchObject({ event: 'identity.provider_failed', outcome: 'failed' });
    // the code of the certificate chain, which the first case shows the authority resolves; not a crash
    expect(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN']).toContain(failure?.['code']);
    expect(running.alive()).toBe(true);
    const after = await call(`${running.origin}/readyz`);
    expect([after.status, isReady(after.text), running.alive()]).toEqual([200, true, true]);
    expect(await rows(running.database.ownerUrl, 'SELECT user_id FROM sessions')).toEqual([]);
    expect(await rows(running.database.ownerUrl, "SELECT id FROM users WHERE issuer <> 'local'")).toEqual([]);
  });
});
