import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ANONYMOUS_ACTOR_ID, errorResponseSchema, meResponseSchema, readyResponseSchema, sourceLinkSegmentOf } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { registeredRoutesOf } from '../app.js';
import { MODES, SECURE, useInstallations, type Installation, type Session } from '../testing/installation.js';
import { HOST, SECURE_ORIGIN } from '../testing/sign-in-rig.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const WITHOUT_ROLE = ['GET /v1/me', 'POST /v1/auth/logout'];

const contractSchema = z.object({ paths: z.record(z.string(), z.record(z.string(), z.object({ responses: z.record(z.string(), z.unknown()) }))) });

/** Each operation of the contract, and the permission its declared refusals call for. */
const contractOperations = () => {
  const document = contractSchema.parse(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../packages/contracts/openapi.json', import.meta.url)), 'utf8')));
  return Object.entries(document.paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([method, operation]) => ({ label: `${method.toUpperCase()} ${path.replace(/\{([A-Za-z]+)\}/g, ':$1')}`, permission: '401' in operation.responses ? 'principal' : 'public' })),
  );
};

/** Waits until no event of a refusal is still to be written, by the count of a route that is no person's. */
async function settled(installation: Installation): Promise<void> {
  await vi.waitFor(async () => expect(readyResponseSchema.parse((await installation.call(undefined, { method: 'GET', url: '/readyz' })).json()).audit.queued).toBe(0), { timeout: 10_000 });
}

const linkUrl = `/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } }))}`;

/** Follows the link as a browser opening it in a tab would, with the headers given. */
const openLink = (installation: Installation, cookie: string | undefined, headers: Readonly<Record<string, string>>) =>
  installation.app.inject({ url: linkUrl, headers: { accept: 'application/json', ...headers, ...(cookie === undefined ? {} : { cookie }) } });

const eventsOf = (installation: Installation) => installation.sql('SELECT id, actor_id, action, result, trace_id FROM audit_events');

/**
 * Calls every route of a person with a body that is not JSON, which only a refusal made before the body is read can answer, and holds the whole installation to what a refusal
 * may leave behind: no read of the source, no row or file changed, and one `access.denied` event for each call.
 */
async function sweep(installation: Installation, session: Session | undefined, expected: { readonly status: number; readonly code: string; readonly actor: string }, skipped: readonly string[] = [], silent: readonly string[] = []) {
  const routes = registeredRoutesOf(installation.app).filter((route) => route.permission === 'principal' && !skipped.includes(`${route.method} ${route.url}`));
  await settled(installation);
  const before = { tables: await installation.tables(), files: installation.files(), events: new Set((await eventsOf(installation)).map((row) => String(row['id']))), reads: installation.executor.calls.length };
  const traces: string[] = [];
  for (const { method, url } of routes) {
    if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new Error(`the sweep cannot call ${method} ${url}`);
    const label = `${method} ${url}`;
    const answer = await installation.call(session, { method, url: url.replace(/:[A-Za-z]+/g, 'x'), ...(method === 'GET' || method === 'HEAD' ? {} : { payload: '{' }) });
    expect(answer.statusCode, label).toBe(expected.status);
    if (method !== 'HEAD') expect(errorResponseSchema.parse(answer.json()).error.code, label).toBe(expected.code);
    expect(answer.headers['x-trace-id'], label).toEqual(expect.stringMatching(/./));
    if (!silent.includes(label)) traces.push(String(answer.headers['x-trace-id']));
  }
  expect(new Set(traces).size).toBe(routes.length - silent.length);
  await settled(installation);
  const added = (await eventsOf(installation)).filter((row) => !before.events.has(String(row['id'])));
  expect(added.map((row) => String(row['trace_id'])).sort()).toEqual([...traces].sort());
  expect(new Set(added.map((row) => JSON.stringify([row['actor_id'], row['action'], row['result']])))).toEqual(new Set([JSON.stringify([expected.actor, 'access.denied', 'denied'])]));
  expect(installation.executor.calls.length).toBe(before.reads);
  expect(await installation.tables()).toBe(before.tables);
  expect(installation.files()).toEqual(before.files);
}

const NOBODY = { status: 401, code: 'UNAUTHENTICATED', actor: ANONYMOUS_ACTOR_ID };

describe.each(MODES)('every route of a person, in %s mode', (mode) => {
  it('is mounted as the contract has it, and refuses a request with no session, reading and changing nothing', async () => {
    const installation = await install(mode);
    const routes = registeredRoutesOf(installation.app);
    const permissions = new Map(routes.map((route) => [`${route.method} ${route.url}`, route.permission]));
    // every operation of the contract is mounted, but those of the other sign-in mode, and is a route of a person exactly where it declares the refusal
    const otherMode = mode === 'sso' ? /^[A-Z]+ \/v1\/(auth\/local\/|me\/password)/ : /^[A-Z]+ \/v1\/auth\/oidc\//;
    const operations = contractOperations().filter((operation) => !otherMode.test(operation.label));
    expect(operations.map((operation) => [operation.label, permissions.get(operation.label)])).toEqual(operations.map((operation) => [operation.label, operation.permission]));
    const heads = routes.filter((route) => route.method === 'HEAD');
    expect(heads.map((route) => [route.url, route.permission])).toEqual(heads.map((route) => [route.url, permissions.get(`GET ${route.url}`)]));
    // the one refusal that leaves no event: every page asks it before anyone is signed in
    await sweep(installation, undefined, NOBODY, [], ['GET /v1/me']);
  });

  it('refuses the session of a person disabled since they signed in, reading and changing nothing', async () => {
    const installation = await install(mode);
    const person = await installation.signIn(installation.people.first);
    expect((await installation.command('disable', '--id', person.userId)).code).toBe(0);
    await sweep(installation, person, NOBODY);
  });

  it('refuses a person with no role, but for their own facts, which name no source, and sign-out', async () => {
    const installation = await install(mode);
    const person = await installation.signIn(installation.people.nogroup);
    // no command makes a person with no role where accounts are kept here
    if (mode === 'user_based') await installation.sql('UPDATE users SET role = NULL WHERE id = $1', [person.userId]);
    expect(await installation.sql('SELECT role FROM users WHERE id = $1', [person.userId])).toEqual([{ role: null }]);
    await installation.age(person);

    await sweep(installation, person, { status: 403, code: 'ACCESS_DENIED', actor: person.userId }, WITHOUT_ROLE);

    const reads = installation.executor.calls.length;
    const me = await installation.call(person, { method: 'GET', url: '/v1/me' });
    expect(me.statusCode).toBe(200);
    expect(meResponseSchema.parse(me.json())).toMatchObject({ principal: { id: person.userId, role: null }, sources: [] });
    expect(installation.executor.calls.length).toBe(reads);
    expect((await installation.call(person, { method: 'POST', url: '/v1/auth/logout', payload: {} })).statusCode).toBeLessThan(300);
    expect((await installation.call(person, { method: 'GET', url: '/v1/me' })).statusCode).toBe(401);
  });
});

describe.each(MODES)('the link that opens in a tab, in %s mode', (mode) => {
  it('refuses insecure transport first, then a missing or dead session whatever its origin, and only then a navigation from elsewhere, reading and renewing nothing', async () => {
    const installation = await install(mode);
    const live = await installation.signIn(installation.people.first);
    const expired = await installation.signIn(installation.people.second);
    const revoked = await installation.signIn(installation.people.nogroup);
    expect((await installation.call(revoked, { method: 'POST', url: '/v1/auth/logout', payload: {} })).statusCode).toBeLessThan(300);
    await installation.sql(`UPDATE sessions SET expires_at = now() - interval '1 second', idle_expires_at = now() - interval '1 second' WHERE user_id = $1`, [expired.userId]);
    const open = (cookie: string | undefined, headers: Readonly<Record<string, string>>) => openLink(installation, cookie, headers);
    const same = { ...SECURE, 'sec-fetch-site': 'same-origin' };
    const foreign = { ...SECURE, origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' };
    // of the form of a token, and never issued
    const dead = [undefined, `__Host-nbx_session=${'a'.repeat(42)}A`, expired.cookie, revoked.cookie];

    const followed = await open(live.cookie, same);
    expect([followed.statusCode, followed.headers['location']]).toEqual([302, 'https://records.example.test/w/W-1']);
    await installation.age(live);
    const before = { tables: await installation.tables(), reads: installation.executor.calls.length };

    for (const cookie of [live.cookie, ...dead]) {
      const insecure = await open(cookie, { host: SECURE.host, 'sec-fetch-site': 'same-origin' });
      expect(insecure.statusCode, insecure.body).toBe(403);
    }
    for (const cookie of dead) {
      const refused = await open(cookie, foreign);
      expect([refused.statusCode, errorResponseSchema.parse(refused.json()).error.code]).toEqual([401, 'UNAUTHENTICATED']);
    }
    // each sign of another site alone, and one beside this origin, which would otherwise count as the person at work
    for (const headers of [{ ...SECURE, origin: 'https://elsewhere.example' }, { ...SECURE, 'sec-fetch-site': 'cross-site' }, { ...SECURE, origin: SECURE_ORIGIN, 'sec-fetch-site': 'cross-site' }]) {
      const elsewhere = await open(live.cookie, headers);
      expect([elsewhere.statusCode, errorResponseSchema.parse(elsewhere.json()).error.code], JSON.stringify(headers)).toEqual([404, 'NOT_FOUND']);
    }
    expect(installation.executor.calls.length).toBe(before.reads);
    expect(await installation.tables()).toBe(before.tables);
  });

  it('refuses a name that is not its own before the session, over cleartext on this machine', async () => {
    const installation = await install(mode, { onLoopback: true });
    const live = await installation.signIn(installation.people.first);
    const own = { host: HOST, 'sec-fetch-site': 'same-origin' };

    expect((await openLink(installation, live.cookie, own)).statusCode).toBe(302);
    await installation.age(live);
    const before = { tables: await installation.tables(), reads: installation.executor.calls.length };

    for (const cookie of [live.cookie, undefined]) {
      const refused = await openLink(installation, cookie, { ...own, host: 'elsewhere.example' });
      expect(refused.statusCode, refused.body).toBe(403);
    }
    expect(installation.executor.calls.length).toBe(before.reads);
    expect(await installation.tables()).toBe(before.tables);
  });
});

describe('a disabled account in sso mode', () => {
  it('gets no session from a valid response of the provider, stays disabled and records no successful sign-in', async () => {
    const installation = await install('sso');
    const person = await installation.signIn(installation.people.first);
    expect((await installation.command('disable', '--id', person.userId)).code).toBe(0);
    const successes = () => installation.sql(`SELECT id FROM audit_events WHERE action = 'auth.signin' AND result = 'success' ORDER BY id`);
    const sessions = () => installation.sql('SELECT * FROM sessions ORDER BY id');
    const before = { successes: await successes(), sessions: await sessions() };
    expect(before.successes).toHaveLength(1);

    const returned = await installation.returnedFromProvider(installation.people.first);
    expect([returned.address.pathname, returned.address.searchParams.has('code')]).toEqual(['/v1/auth/oidc/callback', true]);
    const answer = await returned.present();

    const trace = String(answer.headers['x-trace-id']);
    expect([answer.statusCode, answer.headers['location']]).toEqual([303, `/signin?outcome=failed&traceId=${trace}`]);
    expect([answer.headers['set-cookie']].flat().filter((line) => /nbx_session=[^;]/.test(String(line)))).toEqual([]);
    // the refusal is the one made of the person, after the provider's answer was accepted
    const logged = installation
      .logged()
      .split('\n')
      .filter((line) => line.includes('identity.sign_in_failed'))
      .map((line) => z.object({ stage: z.string(), traceId: z.string() }).parse(JSON.parse(line)));
    expect(logged.filter((line) => line.traceId === trace)).toMatchObject([{ stage: 'person' }]);
    await vi.waitFor(async () => expect(await installation.sql('SELECT action, result FROM audit_events WHERE trace_id = $1', [trace])).toEqual([{ action: 'auth.signin', result: 'failed' }]));
    expect(await successes()).toEqual(before.successes);
    expect(await sessions()).toEqual(before.sessions);
    expect(await installation.sql('SELECT status FROM users WHERE id = $1', [person.userId])).toEqual([{ status: 'disabled' }]);
  });
});
