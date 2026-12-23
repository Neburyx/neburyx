import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionCommand, IdentityMode } from '@neburyx/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../app-store.js';
import { runMigrateCommand } from '../migrate/command.js';
import { runCli } from '../testing/cli.js';
import { authBlockOf } from '../testing/sign-in-mapping.js';
import { baseSource } from '../testing/mapping.js';
import { rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { runExtensionCommand } from './extension-command.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'command-deployment-'));
let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
});

function mappingFile(mode: IdentityMode): string {
  const path = join(folder, `${mode}.yaml`);
  writeFileSync(path, mode === 'none' ? 'sources: []\n' : `auth: ${JSON.stringify(authBlockOf(mode, { organization: 'Example Organization' }))}\nsources: []\n`);
  return path;
}

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  return database;
}

async function startedAs(mode: IdentityMode): Promise<TestDatabase> {
  const database = await migrated();
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize(mode);
  } finally {
    await store.close();
  }
  return database;
}

async function run(database: TestDatabase, mode: IdentityMode, command: ExtensionCommand['run'], file = mappingFile(mode)) {
  let out = '';
  let err = '';
  const io = { stdout: { write: (text: string) => (out += text) }, stderr: { write: (text: string) => (err += text) } };
  const loader = {
    load: () => Promise.resolve({ name: 'test', routeGroups: [], commands: [{ name: 'hello', usage: 'x', needsDeployment: true, run: command }] }),
    loadIdentity: () => Promise.resolve({ name: 'identity', routeGroups: [] }),
  };
  const code = await runExtensionCommand(['hello'], { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file }, io, loader);
  return { code, out, err };
}

/** A change and its event in one transaction of the command's own connection, ended as the caller says. */
function changing(end: 'COMMIT' | 'ROLLBACK'): ExtensionCommand['run'] {
  return async (_args, _env, _io, deployment) => {
    if (deployment === undefined) throw new Error('no deployment');
    const client = new pg.Client({ connectionString: deployment.database.databaseUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(`INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'local', 'synthetic', 'Synthetic Person', 'viewer')`, [deployment.database.newId()]);
      try {
        await deployment.audit.record({ actorId: randomUUID(), actorRole: 'administrator', action: 'export.create', result: 'success', traceId: 'tr-command' }, { transaction: client });
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
      await client.query(end);
      return 0;
    } finally {
      await client.end();
    }
  };
}

const changes = async (database: TestDatabase) => ({
  users: await rows(database.ownerUrl, `SELECT subject FROM users WHERE subject = 'synthetic'`),
  events: await rows(database.ownerUrl, `SELECT action FROM audit_events WHERE trace_id = 'tr-command'`),
});

describe('a command against an installation', () => {
  it('is given the identity settings, and its change and its event commit together', async () => {
    const database = await startedAs('sso');
    let seen: unknown;
    const result = await run(database, 'sso', (args, env, io, deployment) => {
      seen = { mode: deployment?.identityMode, organization: deployment?.organization, terminal: deployment?.terminal, members: Object.keys(deployment ?? {}).sort() };
      return changing('COMMIT')(args, env, io, deployment);
    });
    expect([result.code, result.err]).toEqual([0, '']);
    expect(seen).toEqual({ mode: 'sso', organization: 'Example Organization', terminal: undefined, members: ['audit', 'database', 'identityMode', 'organization', 'sources'] });
    expect(await changes(database)).toEqual({ users: [{ subject: 'synthetic' }], events: [{ action: 'export.create' }] });
  });

  it('is given what a signed link needs: the public origin, the links settings and each source with its entity types', async () => {
    const database = await startedAs('sso');
    let seen: unknown;
    const file = join(folder, 'links.yaml');
    writeFileSync(file, JSON.stringify({ auth: authBlockOf('sso'), server: { public_url: 'https://nbx.example' }, links: { secret_env: 'LINK_SECRET' }, sources: [baseSource()] }));
    const result = await run(database, 'sso', (_args, _env, _io, deployment) => {
      seen = { signIn: deployment?.signIn, sources: deployment?.sources };
      return Promise.resolve(0);
    }, file);
    expect([result.code, result.err]).toEqual([0, '']);
    expect(seen).toEqual({ signIn: { publicOrigin: 'https://nbx.example', links: { secretEnv: 'LINK_SECRET' } }, sources: [{ id: 'demo', entityTypes: ['node_a', 'node_b'] }] });
  });

  it('keeps neither the change nor the event when the command rolls back', async () => {
    const database = await startedAs('none');
    expect((await run(database, 'none', changing('ROLLBACK'))).code).toBe(0);
    expect(await changes(database)).toEqual({ users: [], events: [] });
  });

  it('rolls the change back when the event cannot be written', async () => {
    const database = await startedAs('none');
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${database.appRole}"`);
    const result = await run(database, 'none', changing('COMMIT'));
    expect([result.code, result.err]).toEqual([1, 'the command failed\n']);
    expect(await changes(database)).toEqual({ users: [], events: [] });
  });

  it.each([
    ['the database has not been migrated', () => postgres.newDatabase(), 'none', 'the database has not been migrated; run neburyx migrate'],
    ['no API has started on the database', migrated, 'none', 'the database has no deployment yet; start the API once, then run this again'],
    ['the database stores another mode than the file', () => startedAs('sso'), 'user_based', 'this database was set up with identity mode sso and the configuration names user_based; the mode is fixed at the first start'],
  ] as const)('does not run when %s, and writes nothing', async (_what, prepare, mode, sentence) => {
    const database = await prepare();
    const command = vi.fn<ExtensionCommand['run']>();
    const result = await run(database, mode, command);
    expect([result.code, result.out, result.err]).toEqual([1, '', `${sentence}\n`]);
    expect(command).not.toHaveBeenCalled();
    const tables = await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'deployment'`);
    if (tables.length > 0) expect(await rows(database.ownerUrl, 'SELECT identity_mode FROM deployment')).toEqual(mode === 'user_based' ? [{ identity_mode: 'sso' }] : []);
  });
});

describe('the enterprise migrations a command requires', () => {
  const enterprise = mkdtempSync(join(tmpdir(), 'command-enterprise-'));
  writeFileSync(join(enterprise, '0001-synthetic.sql'), 'CREATE TABLE synthetic_enterprise (id integer);\n');
  afterAll(() => rmSync(enterprise, { recursive: true, force: true }));

  const hello = vi.fn<ExtensionCommand['run']>().mockResolvedValue(0);
  const loader = {
    load: () => Promise.resolve({ name: 'features', routeGroups: [], migrationsDirectory: enterprise, commands: [{ name: 'hello', usage: 'x', needsDeployment: true, run: hello }] }),
    loadIdentity: () => Promise.resolve({ name: 'identity', routeGroups: [] }),
  };

  async function prepared(env: Readonly<Record<string, string>>): Promise<{ readonly database: TestDatabase; readonly command: () => Promise<readonly [number | undefined, string]> }> {
    const database = await postgres.newDatabase();
    let err = '';
    const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (err += text) } };
    const settings = { ...env, NEBURYX_CONFIG: mappingFile('sso') };
    expect(await runMigrateCommand({ ...settings, DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }, { ...io, directory: SHIPPED, extensionLoader: loader }), err).toBe(0);
    const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
    try {
      await store.initialize('sso');
    } finally {
      await store.close();
    }
    return { database, command: async () => [await runExtensionCommand(['hello'], { ...settings, DATABASE_URL: database.appUrl }, io, loader), err] };
  }

  it.each([
    ['nothing of them, with the agent off and no AI or evidence setting', { NEBURYX_AGENT_ENABLED: 'off' }, false],
    ['them, with the agent on', {}, true],
  ] as const)('are those migrate applies under the same settings: %s', async (_what, env, applied) => {
    const { database, command } = await prepared(env);
    const tables = await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_name = 'synthetic_enterprise'`);
    expect(tables).toHaveLength(applied ? 1 : 0);
    expect(await command()).toEqual([0, '']);
  });
});
