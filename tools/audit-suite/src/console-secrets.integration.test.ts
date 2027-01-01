import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLIENT_SECRET } from '@neburyx/test-idp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { furnishedConsole, setRole } from '../../../services/api/src/testing/console-furnish.js';
import { CONSOLE_OPERATIONS, type ConsoleOperation, type ConsoleTargets } from '../../../services/api/src/testing/console-inventory.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../../../services/api/src/testing/database.js';
import { MODES, type Mode, type Session } from '../../../services/api/src/testing/installation.js';
import { PASSWORD } from '../../../services/api/src/testing/sign-in-rig.js';
import { startApiLogged, stopApi } from '../../../services/api/src/testing/start-api.js';
import { TOTP_KEY } from '../../../services/api/src/testing/totp-key.js';
import { secretsIn, surfacesOf, type Surface } from './console-secrets.js';
import { expectNothingMarked, writtenLines } from './marked-events.js';
import { MARKED_CONNECTION, SOURCE_LOGIN, SOURCE_PASSWORD, useMarkedInstallations } from './marked-installations.js';
import { refuseEveryAppend } from './refusing.js';

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const MODEL_KEY = marked('model-key');
const SOURCE_FAULT = marked('source-fault');
const MODEL_FAULT = marked('model-fault');
const DATABASE_FAULT = marked('database-fault');
/** The passwords the test database gives its owner and application roles. */
const DATABASE_PASSWORDS = { 'password of the application’s database role': 'app-password', 'password of the migration role': 'owner-password' };

const keys = mkdtempSync(join(tmpdir(), 'nbx-console-secrets-'));
const tokenKey = join(keys, 'token.key');
writeFileSync(tokenKey, randomBytes(32).toString('hex'), { mode: 0o600 });

/** A model service that fails every call, in words that hold a mark. */
let model: Server;
let modelUrl: string;
let modelCalls = 0;
beforeAll(async () => {
  model = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      modelCalls += 1;
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: MODEL_FAULT } }));
    });
  });
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  modelUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((resolve) => model.close(resolve));
  rmSync(keys, { recursive: true, force: true });
  removeFixtureFolders();
});

/** The test of the source's connection, which is not only the console's, asked beside its operations. */
const SOURCE_TEST: ConsoleOperation = { name: 'test the source', route: 'POST /v1/sources/:id/test', sent: () => ({ method: 'POST', url: '/v1/sources/demo/test' }), administrator: { user_based: 200, sso: 200 }, refused: 403 };
const OPERATIONS = [...CONSOLE_OPERATIONS, SOURCE_TEST];

const linkOf = (body: string): string | undefined => /"link":"([^"]*)"/.exec(body)?.[1];
const valueOf = (cookie: string): string => cookie.slice(cookie.indexOf('=') + 1);

/** An installation furnished as the console's matrix is, what it gave out so far, and the secrets it holds. */
async function swept(mode: Mode) {
  const { site, admin, other, targets, invite } = await furnishedConsole(install, mode, { modelUrl, env: { NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey } });
  const surfaces: Surface[] = [];
  const secrets: Record<string, string> = {
    'source host': new URL(MARKED_CONNECTION.uri).hostname,
    'source database name': MARKED_CONNECTION.database,
    'source login': SOURCE_LOGIN,
    'source password': SOURCE_PASSWORD,
    'model key': MODEL_KEY,
    'identity provider secret': CLIENT_SECRET,
    'authenticator encryption key': TOTP_KEY,
    'password of the local accounts': PASSWORD,
    ...DATABASE_PASSWORDS,
    'address of the application’s database': site.database.appUrl,
    'source fault': SOURCE_FAULT,
    'model fault': MODEL_FAULT,
    'database fault': DATABASE_FAULT,
  };
  site.authenticatorKeys().forEach((key, i) => (secrets[`authenticator key ${i + 1}`] = key));
  for (const [who, session] of [['Administrator', admin], ['other person', other]] as const) {
    secrets[`session cookie of the ${who}`] = valueOf(session.cookie);
    secrets[`proof of the ${who}`] = session.proof;
  }
  const issued = (body: string | undefined): void => {
    const link = body === undefined ? undefined : linkOf(body);
    if (link !== undefined) secrets[`issued link ${Object.keys(secrets).length}`] = link.slice(link.indexOf('#t=') + 3);
  };
  issued(invite);

  const bodies = new Map<string, string>();
  /** Sends each operation and keeps what it answers. */
  const every = async (session: Session | undefined, at: () => Promise<ConsoleTargets>): Promise<Map<string, number>> => {
    const statuses = new Map<string, number>();
    bodies.clear();
    for (const operation of OPERATIONS) {
      const answer = await site.call(session, operation.sent(await at()));
      statuses.set(operation.name, answer.statusCode);
      bodies.set(operation.name, answer.body);
      surfaces.push(...surfacesOf(operation.name, operation.route, answer));
      if (answer.statusCode < 300) issued(answer.body);
    }
    return statuses;
  };

  /** Nothing given out, logged, written to standard output or stored in the trail holds a secret. */
  const expectNoSecret = async (): Promise<void> => {
    // an export made now, so that its file renders what the operations above left in the trail
    const today = new Date().toISOString().slice(0, 10);
    const made = await site.call(admin, { method: 'POST', url: '/v1/admin/audit/exports', payload: { from: today, to: today }, headers: { 'idempotency-key': 'console-swept-afterwards' } });
    expect(made.statusCode, made.body).toBe(201);
    const { id, export: nested } = made.json() as { id?: string; export?: { id: string } };
    const csv = await site.call(admin, { method: 'GET', url: `/v1/exports/${String(id ?? nested?.id)}/download` });
    expect(csv.statusCode, csv.body).toBe(200);
    expect(csv.body.split('\n').length, 'the file holds the events').toBeGreaterThan(5);
    surfaces.push(...surfacesOf('download the export made last', 'GET /v1/exports/:id/download', csv));
    const trail = await site.sql('SELECT to_jsonb(t)::text AS row FROM audit_events t');
    const written: Surface[] = [
      { where: 'the application log', text: site.logged() },
      ...writtenLines().map((text) => ({ where: `an output line (${text.slice(0, 160)})`, text })),
      ...trail.map(({ row }) => ({ where: 'an audit row', text: String(row) })),
    ];
    expect(site.logged(), 'the log is read').not.toBe('');
    expect(trail.length, 'the trail is read').toBeGreaterThan(0);
    expect(secretsIn([...surfaces, ...written], secrets)).toEqual([]);
    await expectNothingMarked(site.database);
  };

  return { site, admin, other, targets, every, bodies, expectNoSecret };
}

describe('what the console gives out, shows and writes down holds no secret', () => {
  it.each(MODES)('when each operation succeeds, and when it is refused, in %s', async (mode) => {
    const { site, admin, other, targets, every, expectNoSecret } = await swept(mode);
    const first = await targets();
    const done = await every(admin, targets);
    for (const operation of CONSOLE_OPERATIONS) expect([operation.name, done.get(operation.name)]).toEqual([operation.name, operation.administrator[mode]]);
    // behind the versions and gone, as a request made from an old page is
    await every(admin, () => Promise.resolve(first));
    await setRole(site, other.userId, 'investigator');
    await every(other, targets);
    await every(undefined, targets);
    await expectNoSecret();
  });

  it.each(MODES)('when the source and the model fail, in %s', async (mode) => {
    const { site, admin, targets, every, bodies, expectNoSecret } = await swept(mode);
    let sourceCalls = 0;
    site.executor.execute = () => {
      sourceCalls += 1;
      return Promise.reject(new Error(SOURCE_FAULT));
    };
    const calledBefore = modelCalls;
    const done = await every(admin, targets);
    // both faults were met where they are raised
    expect(sourceCalls, 'the source is asked').toBeGreaterThan(0);
    expect(modelCalls, 'the model service is asked').toBeGreaterThan(calledBefore);
    expect(done.get('test the source'), bodies.get('test the source')).toBe(500);
    const { outcomes } = JSON.parse(bodies.get('test the model connection') ?? '{}') as { outcomes: { outcome: string }[] };
    expect(outcomes.length).toBeGreaterThan(0);
    for (const { outcome } of outcomes) expect(outcome).toBe('provider-error');
    await expectNoSecret();
  });

  it.each(MODES)('when the audit record cannot be written, in %s', async (mode) => {
    const { site, admin, targets, every, expectNoSecret } = await swept(mode);
    const restore = await refuseEveryAppend(site.database);
    const done = await every(admin, targets);
    await restore();
    expect([...done.values()].filter((status) => status === 503).length).toBeGreaterThan(10);
    await expectNoSecret();
  });

  it.each(MODES)('when the application’s database fails, in %s', async (mode) => {
    const { site, admin, targets, every, expectNoSecret } = await swept(mode);
    const at = await targets();
    // every table but those a session is read from raises on each row the application touches, in words that hold a mark
    await site.sql(`CREATE FUNCTION fail_here() RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '${DATABASE_FAULT}'; END $$`);
    const tables = await site.sql("SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND tablename NOT IN ('sessions', 'users')");
    for (const { name } of tables) {
      await site.sql(`ALTER TABLE ${String(name)} ENABLE ROW LEVEL SECURITY`);
      await site.sql(`CREATE POLICY fail_here ON ${String(name)} USING (public.fail_here()) WITH CHECK (public.fail_here())`);
    }
    const done = await every(admin, () => Promise.resolve(at));
    expect([...done.values()].filter((status) => status >= 500).length, [...done].join('\n')).toBeGreaterThan(10);
    for (const { name } of tables) await site.sql(`ALTER TABLE ${String(name)} DISABLE ROW LEVEL SECURITY`);
    await expectNoSecret();
  });

  it('when the database refuses the login or the database, a migration fails and nothing answers at its address', async () => {
    const { site } = await swept('user_based');
    const server = new URL(site.database.adminUrl);
    const role = marked('role');
    const database = marked('app-database');
    await rows(site.database.adminUrl, `CREATE ROLE "${role}" LOGIN PASSWORD '${marked('role-password')}'`);
    // the application's role is another than the one that migrates, as an installation has it
    await rows(site.database.adminUrl, `CREATE ROLE "${marked('app-role')}" LOGIN`);
    await rows(site.database.adminUrl, `CREATE DATABASE "${database}" OWNER "${role}"`);
    const at = (password: string, name: string, host = server.host): string => `postgres://${role}:${password}@${host}/${name}`;
    const folder = fixtureFolder({ '0001-fails.sql': `DO $$ BEGIN RAISE EXCEPTION '${DATABASE_FAULT}'; END $$;` });
    const faults = {
      'a login refused': { address: at(marked('wrong-password'), database), words: role },
      'a database that is not there': { address: at(marked('role-password'), marked('gone-database')), words: marked('gone-database') },
      'nothing at the address': { address: at(marked('role-password'), database, '127.0.0.1:1'), words: undefined },
      'a migration that raises': { address: at(marked('role-password'), database), words: DATABASE_FAULT },
    };
    const surfaces: Surface[] = [];
    const secrets: Record<string, string> = { 'database password': marked('role-password'), 'wrong password': marked('wrong-password'), 'database role': role, 'database name': database, 'database fault': DATABASE_FAULT, 'missing database name': marked('gone-database') };
    for (const [what, { address, words }] of Object.entries(faults)) {
      secrets[`address with ${what}`] = address;
      const raises = what === 'a migration that raises';
      // the fault the database driver raises does hold the mark that is searched for
      const raised = await attempt(address, raises ? `DO $$ BEGIN RAISE EXCEPTION '${DATABASE_FAULT}'; END $$` : 'SELECT 1').catch((error: Error) => error.message);
      if (words !== undefined) expect(raised, what).toContain(words);
      const migrated = await runInProcess({ DATABASE_MIGRATION_URL: address, DATABASE_APP_ROLE: marked('app-role') }, folder);
      expect(migrated.code, what).not.toBe(0);
      surfaces.push({ where: `the migration’s output with ${what}`, text: `${migrated.stdout}\n${migrated.stderr}` });
      if (raises) {
        expect(migrated.stderr).toContain('migration 0001-fails failed');
        continue;
      }
      const started = await startApiLogged({ DATABASE_URL: address });
      await stopApi(started.result);
      expect(started.result.exitCode, what).not.toBe(0);
      surfaces.push({ where: `the start’s output with ${what}`, text: started.stderr }, { where: `the start’s log with ${what}`, text: started.logged() });
    }
    surfaces.push(...writtenLines().map((text) => ({ where: 'an output line', text })));
    expect(secretsIn(surfaces, secrets)).toEqual([]);
  });
});
