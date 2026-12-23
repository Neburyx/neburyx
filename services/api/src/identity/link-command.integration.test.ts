import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess } from '../testing/database.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { baseSource } from '../testing/mapping.js';
import { startPostgres, type TestDatabase } from '../testing/postgres.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PUBLIC_URL = 'https://nbx.example';
const VARIABLE = 'NEBURYX_TEST_LINK_SECRET';
const SECRET = randomBytes(32);
const BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const folder = mkdtempSync(join(tmpdir(), 'link-'));

let postgres: Awaited<ReturnType<typeof startPostgres>>;
beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

function mappingFile(name: string, content: Record<string, unknown>): string {
  const path = join(folder, `${name}.yaml`);
  writeFileSync(path, stringify({ sources: [], ...content }));
  return path;
}

const SERVER = { public_url: PUBLIC_URL };
const STARTED = mappingFile('started', { auth: authBlockOf('sso'), server: SERVER });
const LINKS = mappingFile('links', { auth: authBlockOf('sso'), server: SERVER, links: { secret_env: VARIABLE }, sources: [baseSource()] });
const OTHER_MODE = mappingFile('other-mode', { auth: authBlockOf('user_based'), server: SERVER, links: { secret_env: VARIABLE }, sources: [baseSource()] });

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const run = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: STARTED }, SHIPPED, BUILD);
  expect([run.code, run.stderr]).toEqual([0, '']);
  return database;
}

/** A database the API has started on once, so it stores the identity mode; nothing runs when the test goes on. */
async function started(): Promise<TestDatabase> {
  const database = await migrated();
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: STARTED, ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV }, undefined, BUILD);
  if (result.exitCode !== 0) throw new Error(stderr);
  await stopApi(result);
  return database;
}

async function link(database: TestDatabase, args: readonly string[], file = LINKS) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, [VARIABLE]: SECRET.toString('base64') };
  const code = await runExtensionCommand(['link', ...args], env, io, BUILD.extensionLoader);
  return { code, stdout, stderr };
}

const events = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT action FROM audit_events ORDER BY occurred_at, id');

describe('neburyx link against an installation', () => {
  it('prints one signed address on the public origin with no application running, and records nothing', async () => {
    const database = await started();
    const before = await events(database);
    const from = Math.floor(Date.now() / 1000);

    const run = await link(database, ['demo', 'node_a', 'A/1', '--case-ref', 'REF 1', '--expires-in', '2']);

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout.split('\n')).toHaveLength(2);
    const address = new URL(run.stdout.trim());
    expect([address.origin, address.pathname]).toEqual([PUBLIC_URL, '/demo/entity/node_a/A%2F1']);
    const expires = address.searchParams.get('expires') ?? '';
    expect(Number(expires) - from).toBeGreaterThanOrEqual(7200);
    expect(Number(expires) - from).toBeLessThanOrEqual(7200 + 60);
    // the signature another system would make from the documented text
    const text = ['demo', 'node_a', 'A/1', 'REF 1', expires].map((field) => `${Buffer.byteLength(field)}:${field}`).join('');
    expect(address.searchParams.get('signature')).toBe(createHmac('sha256', SECRET).update(`neburyx-link-v1${text}`).digest('base64url'));
    expect(await events(database)).toEqual(before);
  });

  it('refuses a source and an entity type the mapping does not name, with nothing on standard output', async () => {
    const database = await started();
    expect(await link(database, ['other', 'node_a', 'A-1'])).toEqual({ code: 1, stdout: '', stderr: 'the mapping file names no source of that ID\n' });
    expect(await link(database, ['demo', 'widget', 'A-1'])).toEqual({ code: 1, stdout: '', stderr: 'the source has no entity type of that name\n' });
  });

  it.each([
    ['the database has not been migrated', () => postgres.newDatabase(), LINKS, 'the database has not been migrated; run neburyx migrate'],
    ['no API has started on the database', migrated, LINKS, 'the database has no deployment yet; start the API once, then run this again'],
    ['the database stores another mode than the file', started, OTHER_MODE, 'this database was set up with identity mode sso and the configuration names user_based; the mode is fixed at the first start'],
  ] as const)('prints no link when %s', async (_what, prepare, file, sentence) => {
    const database = await prepare();
    expect(await link(database, ['demo', 'node_a', 'A-1'], file)).toEqual({ code: 1, stdout: '', stderr: `${sentence}\n` });
  });
});
