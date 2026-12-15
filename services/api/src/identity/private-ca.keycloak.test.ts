import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { meResponseSchema, readyResponseSchema, ssoLoginResponseSchema } from '@neburyx/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { z } from 'zod';
import { rows } from '../testing/database.js';
import { DEADLINE_MS, keycloakBrowser, keycloakClient, keycloakUser, startKeycloak, type KeycloakRealm } from '../testing/keycloak.js';
import { fetchTrusting, makePrivateCa, type PrivateCa } from '../testing/private-ca.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { exportDirectory, webRoot } from '../testing/start-api.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const CLIENT = keycloakClient('neburyx');
const INES = keycloakUser('ines', 'neburyx-investigators');
const REALM: KeycloakRealm = { name: 'private', clients: [CLIENT], users: [INES] };
const READY_MS = 30_000;
const STOP_MS = 5000;
const MIGRATE_MS = 30_000;
const CALLBACK_PATH = '/v1/auth/oidc/callback';

let ca: PrivateCa;
let keycloak: Awaited<ReturnType<typeof startKeycloak>> | undefined;
let postgres: TestPostgres | undefined;
let port: number;
const folder = mkdtempSync(join(tmpdir(), 'private-ca-test-'));
const stoppers: Array<() => Promise<void>> = [];

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port: chosen } = probe.address() as { port: number };
      probe.close(() => resolve(chosen));
    });
  });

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

/** The entry script of the image, as it is, with its paths made those of this checkout: it registers the enterprise code and runs the command named. */
function entrypoint(): string {
  const path = join(folder, 'entrypoint.mjs');
  const here = (relative: string): string => pathToFileURL(join(ROOT, relative)).href;
  writeFileSync(path, readFileSync(join(ROOT, 'deploy/docker/entrypoint.mjs'), 'utf8').replaceAll("'./dist/", `'${here('services/api/dist/')}`).replaceAll("'./ee/", `'${here('ee/')}`));
  return path;
}

/** What the application is started with: nothing of this process's own, so a variable that a developer's machine holds cannot decide the test. */
const environmentOf = (database: TestDatabase, file: string, more: Readonly<Record<string, string>>): Record<string, string> => ({
  PATH: process.env['PATH'] ?? '',
  DATABASE_URL: database.appUrl,
  DATABASE_MIGRATION_URL: database.ownerUrl,
  DATABASE_APP_ROLE: database.appRole,
  NEBURYX_CONFIG: file,
  NEBURYX_HOST: '127.0.0.1',
  NEBURYX_PORT: String(port),
  NEBURYX_WEB_ROOT: webRoot,
  NEBURYX_EXPORT_DIR: exportDirectory,
  OIDC_CLIENT_SECRET: CLIENT.clientSecret,
  ...more,
});

const logLine = z.record(z.string(), z.unknown());
const isReady = (text: string): boolean => {
  const answer = readyResponseSchema.safeParse(JSON.parse(text));
  return answer.success && answer.data.status === 'ready' && answer.data.checks.database === 'ok' && answer.data.checks.migrations === 'ok';
};

/** A request of the test to the application: it ends within the deadline and its body is read. */
async function call(url: string, init: RequestInit = {}, limitMs = DEADLINE_MS): Promise<{ readonly status: number; readonly headers: Headers; readonly text: string }> {
  const answer = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(limitMs), ...init });
  return { status: answer.status, headers: answer.headers, text: await answer.text() };
}

const pairOf = (answer: { readonly headers: Headers }, name: string): string => answer.headers.getSetCookie().map((line) => line.split(';', 1)[0] ?? '').find((pair) => pair.startsWith(`${name}=`)) ?? '';

/** The installed application as an operator runs it: `migrate`, then `api`, in a process of its own, over a database of its own. */
async function installation(trusting: boolean) {
  if (postgres === undefined || keycloak === undefined) throw new Error('the installation is made inside a test');
  const mine = current;
  const database = await postgres.newDatabase();
  const issuer = keycloak.issuer(REALM);
  const origin = `http://localhost:${port}`;
  const file = join(folder, `mapping-${trusting ? 'trusting' : 'plain'}.yaml`);
  writeFileSync(file, stringify({ sources: [], auth: { mode: 'sso', sso: { issuer, client_id: CLIENT.clientId, client_secret_env: 'OIDC_CLIENT_SECRET', roles: { investigator: ['neburyx-investigators'] } } }, server: { public_url: origin } }));
  const env = environmentOf(database, file, trusting ? { NODE_EXTRA_CA_CERTS: ca.authorityFile } : {});
  const script = entrypoint();
  execFileSync(process.execPath, [script, 'migrate'], { env, stdio: 'pipe', timeout: MIGRATE_MS });

  // nothing may answer at the address before this application does: an earlier one left running would be taken for it
  const taken = await call(`${origin}/readyz`).then(() => true, () => false);
  if (taken) throw new Error('something already answers at the address of the application');

  const lines: string[] = [];
  /** Lines of one stream, whole: each stream has its own partial line. */
  const reader = (): ((chunk: Buffer) => void) => {
    let pending = '';
    return (chunk) => {
      pending += chunk.toString('utf8');
      const complete = pending.split('\n');
      pending = complete.pop() ?? '';
      lines.push(...complete.filter((line) => line !== ''));
    };
  };
  if (ending || mine !== current) throw new Error('the case ended before the application was started');
  const child: ChildProcess = spawn(process.execPath, [script, 'api'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let closed = false;
  let failedToStart: Error | undefined;
  child.once('close', () => (closed = true));
  child.once('error', (error) => (failedToStart = error));
  child.stdout?.on('data', reader());
  // what the application writes to stderr is a message of its start, not an event
  child.stderr?.resume();
  // owned from the moment it exists: a start that never gets ready still ends it
  const stop = async (): Promise<void> => {
    if (closed || child.pid === undefined) return;
    const ended = new Promise<void>((resolve) => child.once('close', () => resolve()));
    child.kill('SIGTERM');
    const killer = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
    const gaveUp = new Promise<void>((resolve) => setTimeout(resolve, 2 * STOP_MS).unref());
    try {
      await Promise.race([ended, gaveUp.then(() => Promise.reject(new Error('the application did not end')))]);
    } finally {
      clearTimeout(killer);
    }
  };
  stoppers.push(stop);

  const deadline = Date.now() + READY_MS;
  const listening = (): boolean => lines.some((line) => line.startsWith('{') && String(logLine.parse(JSON.parse(line))['msg']).startsWith('Server listening'));
  for (;;) {
    if (failedToStart !== undefined) throw failedToStart;
    if (closed) throw new Error('the application stopped at its start');
    if (Date.now() > deadline) throw new Error('the application did not become ready');
    // ready is this application's own word that it listens, then its own answer: the port was free a moment before, not held
    if (listening() && (await call(`${origin}/readyz`, {}, Math.max(1, Math.min(DEADLINE_MS, deadline - Date.now()))).then((answer) => answer.status === 200 && isReady(answer.text), () => false)) && !closed) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return {
    origin,
    database,
    alive: () => !closed,
    logged: () => lines.flatMap((line) => (line.startsWith('{') ? [logLine.parse(JSON.parse(line))] : [])),
  };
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
