import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { rows } from '../testing/database.js';
import { getUnderHost } from '../testing/under-host.js';
import { docker, dockerOk, dockerStream } from './docker.js';
import { directKitDependencies, expectedKitPackages, inventoryProblems, WALK_INSTALLED } from './kit-inventory.js';
import { configurationFilesIn, containsText, extractLayers } from './scan.js';
import { baseSource } from '../testing/mapping.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const dockerfile = join(repository, 'deploy/docker/Dockerfile');
const MIGRATIONS_DIRECTORY = join(repository, 'services/api/migrations');

const TAG = `neburyx-image-test:${randomBytes(4).toString('hex')}`;
const HOST_ALIAS = 'host.docker.internal';
const STOP_WITHIN_MS = 5000;
/** The release the test image is built as: a made-up one, so the test can tell what reached the web build. */
const TEST_VERSION = '9.8.7';
const SENTINEL = `sentinel-${randomBytes(8).toString('hex')}`;
const SENTINEL_FOLDER = join(repository, '.image-test-sentinel');
const SENTINEL_FILES = ['.env', 'neburyx.yaml'].map((name) => join(SENTINEL_FOLDER, name));
const execute = promisify(execFile);

let postgres: TestPostgres;
const containers: string[] = [];
const scratch: string[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
  if (existsSync(SENTINEL_FOLDER)) throw new Error(`${SENTINEL_FOLDER} exists; the image test will not overwrite it`);
  try {
    mkdirSync(SENTINEL_FOLDER);
    for (const file of SENTINEL_FILES) writeFileSync(file, `SECRET=${SENTINEL}\n`);
    await dockerStream(['build', '--build-arg', `NEBURYX_VERSION=${TEST_VERSION}`, '-f', dockerfile, '-t', TAG, '.'], repository);
  } finally {
    rmSync(SENTINEL_FOLDER, { recursive: true, force: true });
  }
});

afterAll(async () => {
  for (const name of containers) await docker(['rm', '-f', name]);
  await docker(['rmi', '-f', TAG]);
  for (const folder of scratch) rmSync(folder, { recursive: true, force: true });
  await postgres.stop();
});

function viaHost(url: string): string {
  const reachable = new URL(url);
  reachable.hostname = HOST_ALIAS;
  return reachable.toString();
}

const REACHABLE_WITHIN_MS = 60_000;
let reachable: Promise<void> | undefined;

/** Waits until a container of the image under test can open a connection to the test Postgres through the host alias: the database being ready for the test process does not mean the path from a container is open yet, and the migrate command gives up after ten seconds. */
function postgresReachableFromContainer(): Promise<void> {
  reachable ??= (async () => {
    const { port } = postgres.address();
    const probe = `require('node:net').connect(${port}, '${HOST_ALIAS}').on('connect',()=>process.exit(0)).on('error',(e)=>{console.error(e.code);process.exit(1)});setTimeout(()=>process.exit(1),3000)`;
    const deadline = Date.now() + REACHABLE_WITHIN_MS;
    let last = '';
    while (Date.now() < deadline) {
      const result = await docker(['run', '--rm', '--add-host', `${HOST_ALIAS}:host-gateway`, '--entrypoint', 'node', TAG, '-e', probe]);
      if (result.code === 0) return;
      last = result.stderr.slice(-300);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error(`the test Postgres was not reachable from a container at ${HOST_ALIAS}:${port} within ${REACHABLE_WITHIN_MS / 1000} s: ${last}`);
  })();
  return reachable;
}

async function migratedDatabase(): Promise<TestDatabase> {
  await postgresReachableFromContainer();
  const database = await postgres.newDatabase();
  const result = await docker([
    'run', '--rm', '--add-host', `${HOST_ALIAS}:host-gateway`,
    '-e', `DATABASE_MIGRATION_URL=${viaHost(database.ownerUrl)}`,
    '-e', `DATABASE_APP_ROLE=${database.appRole}`,
    TAG, 'migrate',
  ]);
  expect(result.code, result.stderr).toBe(0);
  return database;
}

/** Waits for the API of a container to answer; when it does not, the failure carries the state of the container and its log, so a start that exited says why. */
async function answersMe(name: string, url: string): Promise<void> {
  try {
    await vi.waitFor(async () => expect((await fetch(`${url}/v1/me`)).status).toBe(200), { timeout: 60_000, interval: 250 });
  } catch (error) {
    const state = await docker(['inspect', '--format', '{{.State.Status}}, exit code {{.State.ExitCode}}', name]);
    const logs = await docker(['logs', name]);
    throw new Error(`the container ${name} did not answer at ${url} (${state.stdout.trim()}):\n${logs.stdout}${logs.stderr}`, { cause: error });
  }
}

async function startApi(database: TestDatabase, command: readonly string[] = ['api']): Promise<{ readonly name: string; readonly url: string }> {
  const name = `neburyx-image-${randomBytes(4).toString('hex')}`;
  containers.push(name);
  await dockerOk([
    'run', '-d', '--name', name, '--add-host', `${HOST_ALIAS}:host-gateway`, '-p', '127.0.0.1::8080',
    '-e', `DATABASE_URL=${viaHost(database.appUrl)}`,
    TAG, ...command,
  ]);
  const mapping = await dockerOk(['port', name, '8080/tcp']);
  const url = `http://127.0.0.1:${mapping.split('\n')[0]?.split(':').pop()}`;
  await answersMe(name, url);
  return { name, url };
}

async function insideImage(script: string): Promise<{ readonly code: number; readonly stdout: string }> {
  const result = await docker(['run', '--rm', '--entrypoint', 'sh', TAG, '-c', script]);
  return { code: result.code, stdout: result.stdout };
}

describe('the image as built', () => {
  it('holds the compiled API, the built web app and the SQL migrations', async () => {
    const found = await insideImage('ls /app/dist/main.js /app/dist/cli.js /app/web/index.html /app/migrations/0001-baseline.sql');
    expect(found.code).toBe(0);
  });

  it('names the release it was built as in the entry page and in the web bundle, from the build argument', async () => {
    const page = await insideImage('cat /app/web/index.html');
    expect(page.stdout).toContain(`<meta name="neburyx-release-version" content="${TEST_VERSION}">`);
    const bundle = await insideImage(`grep -rlF '${TEST_VERSION}' /app/web/assets | head -1`);
    expect(bundle.stdout).toMatch(/\.js/u);
  });

  it('is a Node 24 runtime without the web sources, the TypeScript compiler or the build tool', async () => {
    expect((await insideImage('node --version')).stdout).toMatch(/^v24\./);
    const leftovers = await insideImage(`test ! -e /app/web/src && test ! -e /repo && ! command -v tsc && ! command -v vite && find /app -type d \\( -name typescript -o -name vite \\) -path '*/node_modules/*' 2>/dev/null | head -1`);
    expect(leftovers).toEqual({ code: 0, stdout: '' });
  });

  it('holds neither the test identity provider nor its library', async () => {
    expect(await insideImage(`find /app \\( -name 'oidc-provider*' -o -name 'test-idp' \\)`)).toEqual({ code: 0, stdout: '' });
  });

  it('holds no copy of the contracts package with its test helpers', async () => {
    const found = await insideImage(`find /app -path '*/contracts/dist/index.js' | grep -c . && find /app -path '*/contracts/dist/testing.*'`);
    expect(found.stdout.trim()).toMatch(/^[1-9]\d*$/u);
  });

  it('is built in more than one stage, the first of them named builder', () => {
    const stages = readFileSync(dockerfile, 'utf8').split('\n').filter((line) => /^FROM\s/i.test(line));
    expect(stages.length).toBeGreaterThanOrEqual(2);
    expect(stages[0]).toMatch(/\sAS\s+builder$/i);
    expect(stages.at(-1)).not.toMatch(/\sAS\s/i);
  });
});

describe('the migrate command', () => {
  it('migrates an empty database and exits 0', async () => {
    const database = await migratedDatabase();
    const shipped = readdirSync(MIGRATIONS_DIRECTORY)
      .filter((file) => file.endsWith('.sql'))
      .map((file) => ({ name: file.slice(0, -'.sql'.length) }))
      .sort((left, right) => left.name.localeCompare(right.name));
    expect(shipped.length).toBeGreaterThan(3);
    expect(await rows(database.ownerUrl, 'SELECT name FROM kysely_migration ORDER BY name')).toEqual(shipped);
  });
});

describe('the api command', () => {
  it('serves /v1/me for the local principal and the web app at /', async () => {
    const database = await migratedDatabase();
    const api = await startApi(database);
    const me = await fetch(`${api.url}/v1/me`);
    expect(await me.json()).toMatchObject({ principal: { displayName: 'Local workspace', role: 'administrator' }, edition: 'community' });
    const page = await fetch(`${api.url}/`);
    const shipped = await dockerOk(['run', '--rm', '--entrypoint', 'cat', TAG, '/app/web/index.html']);
    expect(page.status).toBe(200);
    expect((await page.text()).trim()).toBe(shipped);
  });

  it('is what the image runs when it is started with no command', async () => {
    const database = await migratedDatabase();
    const api = await startApi(database, []);
    expect((await fetch(`${api.url}/v1/me`)).status).toBe(200);
  });

  it.each([
    ['SIGTERM', false],
    ['SIGINT', false],
    ['SIGTERM', true],
    ['SIGINT', true],
  ] as const)('stops and exits 0 within five seconds of %s, with a request in progress: %s', async (signal, inProgress) => {
    const database = await migratedDatabase();
    const api = await startApi(database);
    const socket = connect(Number(new URL(api.url).port), '127.0.0.1');
    socket.on('error', () => undefined);
    if (inProgress) {
      await new Promise<void>((resolve) => socket.once('connect', resolve));
      socket.write('GET /v1/me HTTP/1.1\r\nHost: localhost\r\n');
    }
    const sent = Date.now();
    await dockerOk(['kill', '--signal', signal, api.name]);
    expect(await dockerOk(['wait', api.name])).toBe('0');
    expect(Date.now() - sent).toBeLessThan(STOP_WITHIN_MS);
    socket.destroy();
  });
});

describe('the enterprise code in the one image', () => {
  function mappingFolder(ai: unknown): string {
    const folder = mkdtempSync(join(tmpdir(), 'image-preview-'));
    scratch.push(folder);
    writeFileSync(join(folder, 'neburyx.yaml'), stringify({ sources: [], ...(ai === undefined ? {} : { ai }) }));
    return join(folder, 'neburyx.yaml');
  }

  const askFolder = mkdtempSync(join(tmpdir(), 'image-ask-'));
  scratch.push(askFolder);
  // mkdtemp makes the folder readable by its owner only; the image runs as the `node` user (uid 1000), another user on Linux, so the mounted folder must be readable by others
  chmodSync(askFolder, 0o755);
  const ASK_ENV = ['-e', 'NEBURYX_ASK_API_KEY=not-a-real-key', '-e', 'NEBURYX_ASK_MAPPING_FOLDER=/ask-folder', '-v', `${askFolder}:/ask-folder:ro`];

  const withMapping = (file: string, profile: string | undefined): string[] => [
    '-v', `${file}:/etc/neburyx/neburyx.yaml:ro`, '-e', 'NEBURYX_CONFIG=/etc/neburyx/neburyx.yaml',
    ...(profile === undefined ? [] : ['-e', `NEBURYX_PROFILE=${profile}`]),
  ];

  async function migrateWith(database: TestDatabase, extra: readonly string[]) {
    return docker([
      'run', '--rm', '--add-host', `${HOST_ALIAS}:host-gateway`,
      '-e', `DATABASE_MIGRATION_URL=${viaHost(database.ownerUrl)}`, '-e', `DATABASE_APP_ROLE=${database.appRole}`,
      ...extra, TAG, 'migrate',
    ]);
  }

  async function startWith(database: TestDatabase, extra: readonly string[]): Promise<{ readonly name: string; readonly url: string }> {
    const name = `neburyx-image-${randomBytes(4).toString('hex')}`;
    containers.push(name);
    await dockerOk(['run', '-d', '--name', name, '--add-host', `${HOST_ALIAS}:host-gateway`, '-p', '127.0.0.1::8080', '-e', `DATABASE_URL=${viaHost(database.appUrl)}`, ...extra, TAG]);
    const mapping = await dockerOk(['port', name, '8080/tcp']);
    const url = `http://127.0.0.1:${mapping.split('\n')[0]?.split(':').pop()}`;
    await answersMe(name, url);
    return { name, url };
  }

  it('holds the extension, its migrations folder, its summary files, its licence and the entry script', async () => {
    const found = await insideImage('ls /app/ee/ask/dist/index.js /app/ee/ask/prompts/summary-prompt.md /app/ee/migrations/README.md /app/ee/LICENSE /app/entrypoint.mjs');
    expect(found.code).toBe(0);
    expect(JSON.parse(await dockerOk(['inspect', '--format', '{{json .Config.Entrypoint}}', TAG]))).toEqual(['node', 'entrypoint.mjs']);
  });

  it('starts as Community with no profile, no provider key and the agent off: no feature available, community edition, and the extension is never loaded', async () => {
    const database = await migratedDatabase();
    const api = await startWith(database, ['-e', 'NEBURYX_AGENT_ENABLED=off']);
    // the agent's entry is the Community route's own answer from the setting, with no extension loaded
    expect(await (await fetch(`${api.url}/v1/ai/status`)).json()).toEqual({ ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: false, reason: 'switched off' } });
    expect(await (await fetch(`${api.url}/v1/me`)).json()).toMatchObject({ edition: 'community' });
    const logs = await docker(['logs', api.name]);
    expect(logs.stdout + logs.stderr).not.toContain('profile.extension_loaded');
  });

  it('starts with no profile, no provider key and the agent setting unset: the extension loads for the agent alone, the provider features stay off, the edition stays community, and with no source the agent says it is not configured', async () => {
    const database = await migratedDatabase();
    const api = await startApi(database);
    expect(await (await fetch(`${api.url}/v1/ai/status`)).json()).toEqual({ ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: false, reason: 'not configured' } });
    expect(await (await fetch(`${api.url}/v1/me`)).json()).toMatchObject({ edition: 'community' });
    const logs = await docker(['logs', api.name]);
    const text = logs.stdout + logs.stderr;
    expect(text).toContain('profile.extension_loaded');
    expect(text.match(/"event":"agent\.not_configured"/g)).toHaveLength(1);
    expect(text).toContain('"cause":"no-source"');
  });

  it('holds the sign-in code, its licence and its data folder with the password list', async () => {
    const found = await insideImage('ls /app/ee/auth/dist/index.js /app/ee/auth/data/common-passwords.txt /app/ee/LICENSE');
    expect(found.code).toBe(0);
  });

  it('holds the role policy that the sign-in code is loaded with', async () => {
    const found = await insideImage('ls /app/ee/policy/dist/index.js /app/ee/policy/package.json');
    expect(found.code).toBe(0);
  });

  it('holds the audit sealing code that the sign-in code is loaded with', async () => {
    const found = await insideImage('ls /app/ee/audit/dist/index.js /app/ee/audit/package.json /app/ee/audit/node_modules/@neburyx/ee-evidence/package.json');
    expect(found.code).toBe(0);
  });

  it('seals the audit trail of a start with a sign-in mode, and logs each seal with its number and hash and no event', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'image-seals-'));
    scratch.push(folder);
    const file = join(folder, 'neburyx.yaml');
    writeFileSync(file, stringify({ auth: authBlockOf('sso', { organization: 'Example Organization' }), server: { public_url: 'http://localhost:8080' }, sources: [] }));
    const extra = [...withMapping(file, undefined), '-e', 'NEBURYX_AGENT_ENABLED=off', '-e', `OIDC_CLIENT_SECRET=${SSO_SECRET_ENV.OIDC_CLIENT_SECRET}`];
    const database = await postgres.newDatabase();
    await postgresReachableFromContainer();
    const migrated = await migrateWith(database, extra);
    expect(migrated.code, migrated.stderr).toBe(0);
    await rows(database.ownerUrl, `SELECT public.audit_partition_ensure('2026-03-01'::date)`);
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id) VALUES ('0192f000-0000-7000-8000-000000000001', '2026-03-01T10:01:00Z', '0192f000-0000-7000-8000-00000000ffff', 'investigator', 'graph.expand', 'success', 'trace-image-seal')`,
    );
    const name = `neburyx-image-${randomBytes(4).toString('hex')}`;
    containers.push(name);
    await dockerOk(['run', '-d', '--name', name, '--add-host', `${HOST_ALIAS}:host-gateway`, '-p', '127.0.0.1::8080', '-e', `DATABASE_URL=${viaHost(database.appUrl)}`, ...extra, TAG]);
    await vi.waitFor(async () => expect(Number((await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM audit_seals'))[0]?.['n'])).toBeGreaterThanOrEqual(1), { timeout: 90_000, interval: 500 });
    const first = await rows(database.ownerUrl, `SELECT seq::text AS seq, event_count, signature IS NULL AS unsigned, encode(seal_hash, 'hex') AS seal_hash FROM audit_seals ORDER BY seq LIMIT 1`);
    expect(first[0]).toMatchObject({ seq: '1', event_count: 1, unsigned: true });
    const logs = await docker(['logs', name]);
    const text = logs.stdout + logs.stderr;
    expect(text).toContain('"event":"audit.seal"');
    expect(text).toContain(String(first[0]?.['seal_hash']));
    expect(text).not.toContain('trace-image-seal');
    expect(text).not.toContain('"event":"audit.seal_failed"');
  });

  it('migrates and starts with a sign-in mode and the agent off: every person is refused, and the public facts say the mode and the organization', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'image-mode-'));
    scratch.push(folder);
    const file = join(folder, 'neburyx.yaml');
    writeFileSync(file, stringify({ auth: authBlockOf('sso', { organization: 'Example Organization' }), server: { public_url: 'http://localhost:8080' }, sources: [] }));
    const extra = [...withMapping(file, undefined), '-e', 'NEBURYX_AGENT_ENABLED=off', '-e', `OIDC_CLIENT_SECRET=${SSO_SECRET_ENV.OIDC_CLIENT_SECRET}`];
    const database = await postgres.newDatabase();
    await postgresReachableFromContainer();
    const migrated = await migrateWith(database, extra);
    expect(migrated.code, migrated.stderr).toBe(0);
    const name = `neburyx-image-${randomBytes(4).toString('hex')}`;
    containers.push(name);
    await dockerOk(['run', '-d', '--name', name, '--add-host', `${HOST_ALIAS}:host-gateway`, '-p', '127.0.0.1::8080', '-e', `DATABASE_URL=${viaHost(database.appUrl)}`, ...extra, TAG]);
    const mapping = await dockerOk(['port', name, '8080/tcp']);
    const url = `http://127.0.0.1:${mapping.split('\n')[0]?.split(':').pop()}`;
    await vi.waitFor(async () => expect((await fetch(`${url}/healthz`)).status).toBe(200), { timeout: 60_000, interval: 250 });
    // the port is published under another number, so the request names the public address itself, which `fetch` cannot
    expect((await getUnderHost(`${url}/v1/me`, 'localhost:8080')).status).toBe(401);
    expect((await getUnderHost(`${url}/v1/me`, 'other.example')).status).toBe(403);
    expect(JSON.parse((await getUnderHost(`${url}/v1/auth/sign-in`, 'localhost:8080')).body)).toEqual({ identityMode: 'sso', organization: 'Example Organization', syntheticData: false });
  });

  it('starts a file without hidden_types as before, and refuses the same file with a rule that hides something, naming the setting', async () => {
    const mappingWith = (hidden: Record<string, unknown>): string => {
      const folder = mkdtempSync(join(tmpdir(), 'image-rules-'));
      scratch.push(folder);
      const file = join(folder, 'neburyx.yaml');
      writeFileSync(file, stringify({ auth: authBlockOf('sso', { organization: 'Example Organization' }), server: { public_url: 'http://localhost:8080' }, sources: [baseSource(hidden)] }, { aliasDuplicateObjects: false }));
      return file;
    };
    const extra = (file: string): string[] => [
      ...withMapping(file, undefined), '-e', 'NEBURYX_AGENT_ENABLED=off', '-e', `OIDC_CLIENT_SECRET=${SSO_SECRET_ENV.OIDC_CLIENT_SECRET}`,
      '-e', 'DEMO_USER=synthetic-user', '-e', 'DEMO_PASSWORD=synthetic-password',
    ];
    const without = extra(mappingWith({}));
    const database = await postgres.newDatabase();
    await postgresReachableFromContainer();
    const migrated = await migrateWith(database, without);
    expect(migrated.code, migrated.stderr).toBe(0);

    const refusedName = `neburyx-image-${randomBytes(4).toString('hex')}`;
    containers.push(refusedName);
    const refused = await docker(['run', '--name', refusedName, '--add-host', `${HOST_ALIAS}:host-gateway`, '-e', `DATABASE_URL=${viaHost(database.appUrl)}`, ...extra(mappingWith({ hidden_types: { viewer: { entities: ['node_a'] } } })), TAG]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('invalid configuration: the loaded policy cannot enforce hidden_types');

    const name = `neburyx-image-${randomBytes(4).toString('hex')}`;
    containers.push(name);
    await dockerOk(['run', '-d', '--name', name, '--add-host', `${HOST_ALIAS}:host-gateway`, '-p', '127.0.0.1::8080', '-e', `DATABASE_URL=${viaHost(database.appUrl)}`, ...without, TAG]);
    const mapping = await dockerOk(['port', name, '8080/tcp']);
    const url = `http://127.0.0.1:${mapping.split('\n')[0]?.split(':').pop()}`;
    await vi.waitFor(async () => expect((await fetch(`${url}/healthz`)).status).toBe(200), { timeout: 60_000, interval: 250 });
  });

  it('migrates and starts as the preview with both parts set: the AI status route answers and the edition is enterprise', async () => {
    const file = mappingFolder({ preview: true });
    const database = await postgres.newDatabase();
    const migrated = await migrateWith(database, withMapping(file, 'enterprise'));
    expect(migrated.code, migrated.stderr).toBe(0);
    expect(await rows(database.ownerUrl, `SELECT to_regclass('public.kysely_migration_ee') IS NOT NULL AS found`)).toEqual([{ found: true }]);
    const api = await startWith(database, [...withMapping(file, 'enterprise'), ...ASK_ENV]);
    expect(await (await fetch(`${api.url}/v1/ai/status`)).json()).toEqual({ ask: { available: true }, summary: { available: false }, assistant: { available: true, messageWords: 1000, model: 'claude-sonnet-5-5' }, agent: { available: false, reason: 'not configured' } });
    expect(await (await fetch(`${api.url}/v1/me`)).json()).toMatchObject({ edition: 'enterprise' });
    const logs = await docker(['logs', api.name]);
    expect(logs.stdout + logs.stderr).toContain('profile.extension_loaded');
  });

  it('records the audit events of a preview start and of a Community start in audit_events', async () => {
    const file = mappingFolder({ preview: true });
    const database = await postgres.newDatabase();
    expect((await migrateWith(database, withMapping(file, 'enterprise'))).code).toBe(0);
    const api = await startWith(database, [...withMapping(file, 'enterprise'), ...ASK_ENV]);
    expect((await fetch(`${api.url}/v1/entities/no-such-source/thing/1`)).status).toBeGreaterThanOrEqual(400);
    await vi.waitFor(async () => expect(await rows(database.ownerUrl, 'SELECT result, actor_role FROM audit_events')).toEqual([{ result: 'denied', actor_role: 'administrator' }]), { timeout: 20_000, interval: 250 });
    const community = await migratedDatabase();
    const plain = await startApi(community);
    expect((await fetch(`${plain.url}/v1/entities/no-such-source/thing/1`)).status).toBeGreaterThanOrEqual(400);
    await vi.waitFor(async () => expect(await rows(community.ownerUrl, 'SELECT result, actor_role FROM audit_events')).toEqual([{ result: 'denied', actor_role: 'administrator' }]), { timeout: 20_000, interval: 250 });
  });

  it.each([
    ['the profile without ai.preview', undefined, 'enterprise', 'NEBURYX_PROFILE=enterprise is set but ai.preview: true is not set'],
    ['ai.preview without the profile', { preview: true }, undefined, 'ai.preview: true is set in the mapping file but NEBURYX_PROFILE=enterprise is not set'],
  ])('refuses %s, in api and in migrate, with exit 1 and the message', async (_name, ai, profile, message) => {
    const file = mappingFolder(ai);
    const database = await postgres.newDatabase();
    const migrated = await migrateWith(database, withMapping(file, profile));
    expect(migrated.code).toBe(1);
    expect(migrated.stderr).toContain(message);
    const api = await docker(['run', '--rm', '--add-host', `${HOST_ALIAS}:host-gateway`, '-e', `DATABASE_URL=${viaHost(database.appUrl)}`, ...withMapping(file, profile), TAG, 'api']);
    expect(api.code).toBe(1);
    expect(api.stderr).toContain(message);
  });
});

describe('a command the image does not have', () => {
  it('exits 2 and prints the usage line', async () => {
    const result = await docker(['run', '--rm', TAG, 'bogus']);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('usage: neburyx api | migrate | test-source --name <source> [--write-probe] | source rebind <source> [--confirm <source>] | init --source <source> --uri <uri> [--database <name>] [--username-env <name>] [--password-env <name>] [--connect-wait-ms <ms>] [--out <file>]\n');
  });
});

describe('the test-source command', () => {
  it('exits 2 and prints its usage line for arguments it does not take', async () => {
    const result = await docker(['run', '--rm', TAG, 'test-source']);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe('usage: neburyx test-source --name <source> [--write-probe]\n');
  });

  it('exits 1 naming DATABASE_URL when it is not set, and the mapping file when that is missing', async () => {
    const bare = await docker(['run', '--rm', TAG, 'test-source', '--name', 'alpha']);
    expect(bare.code).toBe(1);
    expect(bare.stderr).toBe('invalid configuration: DATABASE_URL\n');
    const noMapping = await docker(['run', '--rm', '-e', 'DATABASE_URL=postgres://app@db.example.test:5432/neburyx', TAG, 'test-source', '--name', 'alpha']);
    expect(noMapping.code).toBe(1);
    expect(noMapping.stderr).toBe('test-source needs NEBURYX_CONFIG, the path of the mapping file\n');
  });
});

describe('a file mounted into the container', () => {
  it('can be read from inside', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'image-mount-'));
    scratch.push(folder);
    writeFileSync(join(folder, 'neburyx.yaml'), 'mounted: true\n');
    const result = await docker(['run', '--rm', '-v', `${join(folder, 'neburyx.yaml')}:/mnt/neburyx.yaml:ro`, '--entrypoint', 'cat', TAG, '/mnt/neburyx.yaml']);
    expect(result).toMatchObject({ code: 0, stdout: 'mounted: true\n' });
    expect(existsSync(join(folder, 'neburyx.yaml'))).toBe(true);
  });
});

async function unpackedImage(): Promise<{ readonly saved: string; readonly layers: readonly string[] }> {
  const folder = mkdtempSync(join(tmpdir(), 'image-save-'));
  scratch.push(folder);
  const archive = join(folder, 'image.tar');
  await dockerOk(['save', '-o', archive, TAG]);
  const saved = join(folder, 'saved');
  mkdirSync(saved);
  await execute('tar', ['-xf', archive, '-C', saved], { maxBuffer: 256 * 1024 * 1024 });
  const layersFolder = join(folder, 'layers');
  mkdirSync(layersFolder);
  return { saved, layers: await extractLayers(saved, layersFolder) };
}

describe('what the image holds', () => {
  it('has no trace of a .env file or a neburyx.yaml that was in the build context, in any layer, its environment or its history', async () => {
    const { saved, layers } = await unpackedImage();
    expect(layers.length).toBeGreaterThan(0);
    for (const where of [saved, ...layers]) expect(await containsText(where, SENTINEL)).toBe(false);
    expect(await dockerOk(['inspect', '--format', '{{json .Config}}', TAG])).not.toContain(SENTINEL);
    expect(await dockerOk(['history', '--no-trunc', '--format', '{{.CreatedBy}}', TAG])).not.toContain(SENTINEL);
  });

  it('configures no database setting and holds no file named neburyx.yaml or .env', async () => {
    const environment = z.array(z.string()).parse(JSON.parse(await dockerOk(['inspect', '--format', '{{json .Config.Env}}', TAG])));
    expect(environment.filter((entry) => /^(DATABASE_URL|DATABASE_MIGRATION_URL|DATABASE_APP_ROLE)=/.test(entry))).toEqual([]);
    const { layers } = await unpackedImage();
    for (const layer of layers) expect(configurationFilesIn(layer)).toEqual([]);
  });

  it('refuses to start the api command without DATABASE_URL, naming the key', async () => {
    const result = await docker(['run', '--rm', TAG, 'api']);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe('invalid configuration: DATABASE_URL\n');
  });
});

describe('who runs the container', () => {
  it('is not root', async () => {
    const database = await migratedDatabase();
    const api = await startApi(database);
    const owner = await dockerOk(['exec', api.name, 'sh', '-c', 'cat /proc/1/status | grep ^Uid']);
    expect(owner.split(/\s+/)[1]).not.toBe('0');
  });

  it('can read a mounted file but cannot write into the application folder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'image-user-'));
    scratch.push(folder);
    writeFileSync(join(folder, 'neburyx.yaml'), 'mounted: true\n');
    const result = await docker([
      'run', '--rm', '-v', `${join(folder, 'neburyx.yaml')}:/mnt/neburyx.yaml:ro`, '--entrypoint', 'sh', TAG, '-c',
      'cat /mnt/neburyx.yaml && touch /app/new-file',
    ]);
    expect(result.stdout).toBe('mounted: true\n');
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/Permission denied/);
  });
});

const SMOKE = join(fileURLToPath(new URL('.', import.meta.url)), 'library-smoke.mjs');
const smokeSchema = z.object({ loaded: z.array(z.string()), resolved: z.record(z.string(), z.object({ file: z.string(), version: z.string() })), worker: z.string(), check: z.object({ first: z.string(), second: z.string(), kept: z.number() }) });

describe('what the packaged product holds', () => {
  const runSmoke = (extra: readonly string[] = []) =>
    docker(['run', '--rm', '--network', 'none', '-v', `${SMOKE}:/smoke/library-smoke.mjs:ro`, '--entrypoint', 'node', ...extra, TAG, '--experimental-import-meta-resolve', '/smoke/library-smoke.mjs']);

  it('loads the Assistant, resolves the kit packages under /app and runs a check in the library worker, with no network, key or database', async () => {
    const result = await runSmoke();
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    const smoke = smokeSchema.parse(JSON.parse(result.stdout));
    expect(smoke.loaded).toEqual(['ee/ask/dist/index.js', 'ee/ask/dist/assistant/view-answer.js']);
    const lockfile = readFileSync(join(repository, 'pnpm-lock.yaml'), 'utf8');
    const expected = expectedKitPackages(lockfile, 'ee/ask');
    const direct = Object.keys(smoke.resolved).filter((key) => key.startsWith('/app/ee/ask/package.json ')).map((key) => key.slice('/app/ee/ask/package.json '.length)).sort();
    expect(direct).toEqual(directKitDependencies(lockfile, 'ee/ask'));
    expect(new Set(Object.keys(smoke.resolved).map((key) => key.slice(key.lastIndexOf(' ') + 1)))).toEqual(new Set(expected.keys()));
    for (const [key, { file, version }] of Object.entries(smoke.resolved)) {
      expect(file.startsWith('/app/'), key).toBe(true);
      expect(version, key).toBe(expected.get(key.slice(key.lastIndexOf(' ') + 1)));
    }
    expect(smoke.worker).toMatch(/^\/app\/ee\/ask\/node_modules\/.+\/@neburyx-kit\/grounded-answers\/dist\/check-worker\.js$/u);
    expect(smoke.check).toEqual({ first: 'done', second: 'done', kept: 1 });
  });

  it('leaves no file of the smoke in the image', async () => {
    const result = await docker(['run', '--rm', '--network', 'none', '--entrypoint', 'sh', TAG, '-c', 'test ! -e /smoke && ! find / -xdev -name "library-smoke*" 2>/dev/null | grep -q .']);
    expect(result.code).toBe(0);
  });

  it('keeps the configuration of the image and the entry script as they were', async () => {
    const config = z.object({ User: z.string(), ExposedPorts: z.record(z.string(), z.unknown()), Entrypoint: z.array(z.string()), Cmd: z.array(z.string()), WorkingDir: z.string(), Env: z.array(z.string()) }).parse(JSON.parse(await dockerOk(['image', 'inspect', TAG, '--format', '{{json .Config}}'])));
    expect(config.User).toBe('node');
    expect(Object.keys(config.ExposedPorts)).toEqual(['8080/tcp']);
    expect(config.Entrypoint).toEqual(['node', 'entrypoint.mjs']);
    expect(config.Cmd).toEqual(['api']);
    expect(config.WorkingDir).toBe('/app');
    expect(config.Env.filter((entry) => /^(?:NEBURYX_|NODE_ENV=|NODE_OPTIONS=)/u.test(entry)).sort()).toEqual(['NEBURYX_CONTAINER=true', 'NEBURYX_HOST=0.0.0.0', 'NEBURYX_WEB_ROOT=/app/web', 'NODE_ENV=production']);
    const entrypoint = await docker(['run', '--rm', '--network', 'none', '--entrypoint', 'cat', TAG, '/app/entrypoint.mjs']);
    expect(entrypoint.stdout).toBe(readFileSync(join(repository, 'deploy/docker/entrypoint.mjs'), 'utf8'));
  });

  it('fails the smoke with a refused run and no value when the worker script is deleted in a container, and leaves the image whole', async () => {
    const name = `neburyx-worker-control-${randomBytes(4).toString('hex')}`;
    const worker = 'ls /app/ee/ask/node_modules/.pnpm/@neburyx-kit+grounded-answers*/node_modules/@neburyx-kit/grounded-answers/dist/check-worker.js';
    containers.push(name);
    await dockerOk(['run', '-d', '--name', name, '--network', 'none', '-v', `${SMOKE}:/smoke/library-smoke.mjs:ro`, '--entrypoint', 'sleep', TAG, '600']);
    await dockerOk(['exec', '--user', 'root', name, 'sh', '-c', `rm -f $(${worker})`]);
    expect((await docker(['exec', name, 'sh', '-c', worker])).code).not.toBe(0);
    const result = await docker(['exec', '--user', 'node', name, 'node', '--experimental-import-meta-resolve', '/smoke/library-smoke.mjs']);
    expect(result.code).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('the second run was refused: worker-failed, with no value');
    await dockerOk(['rm', '-f', name]);
    expect((await dockerOk(['ps', '-a', '--filter', `name=${name}`, '--format', '{{.Names}}']))).toBe('');
    expect((await docker(['run', '--rm', '--network', 'none', '--entrypoint', 'sh', TAG, '-c', worker])).code).toBe(0);
  });
});

describe('the kit packages the image holds', () => {
  const lockfile = readFileSync(join(repository, 'pnpm-lock.yaml'), 'utf8');
  const installedIn = async (root: string): Promise<Map<string, string>> => {
    const result = await docker(['run', '--rm', '--network', 'none', '--entrypoint', 'node', TAG, '-e', WALK_INSTALLED, root]);
    expect(result.code).toBe(0);
    return new Map(Object.entries(z.record(z.string(), z.string()).parse(JSON.parse(result.stdout))));
  };

  it.each([
    ['services/api', '/app/node_modules'],
    ['ee/ask', '/app/ee/ask/node_modules'],
  ])('holds exactly the packages of the lockfile for %s under %s', async (importer, root) => {
    expect(inventoryProblems(expectedKitPackages(lockfile, importer), await installedIn(root))).toEqual([]);
  });
});
