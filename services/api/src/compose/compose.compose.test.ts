import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { sourcesResponseSchema } from '@neburyx/contracts';
import { stringify } from 'yaml';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docker, dockerOk, dockerStream } from '../image/docker.js';
import { baseSource } from '../testing/mapping.js';
import { getUnderHost } from '../testing/under-host.js';
import { planImages } from './image-plan.js';
import { buildDerivedImage, composeFile, destroyAll, repository, serviceOf, Stack, type EventRecorder, type StackOptions } from './stack.js';

const images = planImages(process.env, { image: 'neburyx-compose-test', tag: `a-${randomBytes(3).toString('hex')}` });
const IMAGE = images.image;
const TAG_A = images.tag;
const TAG_B = `b-${randomBytes(3).toString('hex')}`;
const TAG_C = `c-${randomBytes(3).toString('hex')}`;
const stacks: Stack[] = [];
const recorders: EventRecorder[] = [];

/** The number after the last shipped migration, so a migration the test adds comes after every one the older image has run. */
const NEXT_MIGRATION = String(
  Math.max(...readdirSync(fileURLToPath(new URL('../../migrations', import.meta.url))).flatMap((name) => Number(/^(\d{4})-/.exec(name)?.[1] ?? Number.NaN) || [])) + 1,
).padStart(4, '0');

beforeAll(async () => {
  if (images.built) await dockerStream(['build', '-f', 'deploy/docker/Dockerfile', '-t', `${IMAGE}:${TAG_A}`, '.'], repository);
  await buildDerivedImage(
    `${IMAGE}:${TAG_A}`,
    `${IMAGE}:${TAG_B}`,
    `${NEXT_MIGRATION}-upgrade-marker.sql`,
    'CREATE TABLE upgrade_marker (id integer PRIMARY KEY);\nINSERT INTO upgrade_marker (id) VALUES (1);\n',
  );
  await buildDerivedImage(
    `${IMAGE}:${TAG_A}`,
    `${IMAGE}:${TAG_C}`,
    `${NEXT_MIGRATION}-broken.sql`,
    'CREATE TABLE half_done (id integer);\nSELECT * FROM table_that_does_not_exist;\n',
  );
});

afterAll(async () => {
  try {
    await Promise.all(recorders.map((recorder) => recorder.stop()));
    await destroyAll(stacks);
  } finally {
    for (const tag of images.built ? [TAG_C, TAG_B, TAG_A] : [TAG_C, TAG_B]) await docker(['rmi', '-f', `${IMAGE}:${tag}`]);
  }
});

async function newStack(extra: { readonly omit?: readonly string[]; readonly overrides?: readonly string[]; readonly settings?: Readonly<Record<string, string>>; readonly mapping?: StackOptions['mapping'] } = {}): Promise<Stack> {
  const stack = await Stack.create({ image: IMAGE, tag: TAG_A, ...extra });
  stacks.push(stack);
  return stack;
}

describe('a password or the cursor key that breaks its rule', () => {
  const SHELL_HOSTILE = `a"b$(id);c\`d`;
  const CASES: readonly (readonly [string, string, string, string])[] = [
    ['a cursor key that is too short', 'NEBURYX_CURSOR_KEY', 'short', 'NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes'],
    ['a cursor key of 31 bytes', 'NEBURYX_CURSOR_KEY', randomBytes(31).toString('base64'), 'NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes'],
    ['a cursor key with a quote, a dollar sign and a semicolon', 'NEBURYX_CURSOR_KEY', SHELL_HOSTILE, 'NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes'],
    ['an admin password with a character that is not a letter or digit', 'NEBURYX_DB_ADMIN_PASSWORD', 'has-a-hyphen', 'NEBURYX_DB_ADMIN_PASSWORD-letters-and-digits-only'],
    ['a migration password with a quote, a dollar sign and a semicolon', 'NEBURYX_DB_MIGRATION_PASSWORD', SHELL_HOSTILE, 'NEBURYX_DB_MIGRATION_PASSWORD-letters-and-digits-only'],
    ['an app password with a space', 'NEBURYX_DB_APP_PASSWORD', 'two words', 'NEBURYX_DB_APP_PASSWORD-letters-and-digits-only'],
  ];

  it.each(CASES)('stops docker compose up naming the setting and the rule, before anything starts, for %s', async (_label, variable, value, service) => {
    const stack = await newStack({ settings: { [variable]: `'${value}'` } });
    const result = await stack.compose(['up', '--wait', '--wait-timeout', '60']);
    const output = `${result.stdout}${result.stderr}`;
    expect(result.code).not.toBe(0);
    expect(output).toContain(`service "${service}" didn't complete successfully`);
    expect(output).not.toContain(value);
    expect(await stack.everStarted()).not.toEqual(expect.arrayContaining(['db']));
    for (const started of await stack.everStarted()) expect(started.startsWith('NEBURYX_'), started).toBe(true);
    const logs = (await stack.compose(['logs', '--no-log-prefix', service])).stdout;
    expect(logs).toContain(`${variable} must be`);
    expect(logs).toMatch(/openssl rand -(hex 24|base64 32)/);
    expect(logs).not.toContain(value);
  });

  it('lets a valid password and a valid cursor key through (every other test brings the stack up with them)', async () => {
    const stack = await newStack({ settings: { NEBURYX_CURSOR_KEY: randomBytes(32).toString('base64').replace(/=+$/, '') } });
    expect((await stack.up()).code).toBe(0);
  });
});

describe('the cursor key', () => {
  const COMPOSE_DIRECTORY = fileURLToPath(new URL('../../../../deploy/compose/', import.meta.url));

  it('is given to the api container, and the api logs no warning about a key it made itself', async () => {
    const stack = await newStack();
    expect((await stack.up()).code).toBe(0);
    const live = (await stack.compose(['exec', '-T', 'api', 'env'])).stdout;
    expect(live).toContain(`NEBURYX_CURSOR_KEY=${stack.cursorKey}`);
    const logs = (await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout;
    expect(logs).not.toContain('cursor.key_not_set');
    expect(logs).not.toContain(stack.cursorKey);
  });

  it('keeps a page cursor valid across a restart of the api container', async () => {
    const stack = await newStack();
    expect((await stack.up()).code).toBe(0);
    await stack.psql(
      `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('restart-source', 'restart-source', 'neo4j', 'bolt://unused:7687', 'neo4j', 'U:P', 'c', 'i');
       INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) SELECT gen_random_uuid(), 'restart-source', 'i', id, 'Restart ' || n FROM users, generate_series(1, 3) AS n WHERE issuer = 'local'`,
    );
    const first = await fetch(`${stack.url}/v1/investigations?limit=1`);
    expect(first.status).toBe(200);
    const body = z.object({ items: z.array(z.unknown()).length(1), nextCursor: z.string() }).parse(await first.json());

    expect((await stack.compose(['restart', 'api'])).code).toBe(0);
    await vi.waitFor(async () => expect((await fetch(`${stack.url}/readyz`)).status).toBe(200), { timeout: 60_000, interval: 1000 });

    const next = await fetch(`${stack.url}/v1/investigations?limit=1&cursor=${encodeURIComponent(body.nextCursor)}`);
    expect(next.status).toBe(200);
    expect(z.object({ items: z.array(z.unknown()).length(1) }).parse(await next.json()).items).toHaveLength(1);
  });

  it('stops the api with exit code 1 and a message that names the variable and does not repeat its value, for a key that is base64 of 32 bytes but not in canonical form', async () => {
    const bad = `${'A'.repeat(42)}B`;
    const stack = await newStack({ settings: { NEBURYX_CURSOR_KEY: bad } });
    const recorder = await stack.record();
    try {
      const since = Date.now() * 1e6;
      const result = await stack.compose(['up', '--wait', '--wait-timeout', '60']);
      expect(result.code).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).not.toContain(bad);
      await recorder.sync();
      const died = recorder.since(since).find((event) => serviceOf(event) === 'api' && event.Action === 'die');
      expect(died?.Actor.Attributes['exitCode']).toBe('1');
      const logs = (await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout;
      expect(logs).toContain('invalid configuration: NEBURYX_CURSOR_KEY');
      expect(logs).not.toContain(bad);
    } finally {
      await recorder.stop();
    }
  });

  it('is explained by the settings example and the README, with the command that makes one and the rule that it is never committed', () => {
    for (const file of ['.env.example', 'README.md']) {
      const text = readFileSync(`${COMPOSE_DIRECTORY}${file}`, 'utf8');
      expect(text, file).toContain('NEBURYX_CURSOR_KEY');
      expect(text, file).toContain('openssl rand -base64 32');
      expect(text.toLowerCase(), file).toContain('never commit');
    }
  });
});

const SOURCE_ENV_FILE = join(repository, 'deploy/compose/source.env');
const SOURCE_MAPPING = `sources:
  - id: compose-source
    uri: "bolt://neo4j.unused.example:7687"
    database: neo4j
    auth: { kind: basic, username_env: COMPOSE_TEST_USER, password_env: COMPOSE_TEST_PASSWORD }
    entities:
      - type: account
        label: Account
        stable_id: accountId
`;

/** Writes `deploy/compose/source.env` for the length of one test: the file the shipped compose file reads is the one next to it. */
async function withSourceEnv<T>(text: string, run: () => Promise<T>): Promise<T> {
  writeFileSync(SOURCE_ENV_FILE, text, { mode: 0o600 });
  try {
    return await run();
  } finally {
    rmSync(SOURCE_ENV_FILE, { force: true });
  }
}

describe('the mapping and the source login', () => {
  it('stops the migrate service with a message naming the mapping file when the config folder holds none, and starts with no sources once the example is copied', async () => {
    const missing = await newStack({ mapping: 'none' });
    const failed = await missing.compose(['up', '--wait', '--wait-timeout', '60']);
    expect(failed.code).not.toBe(0);
    const logs = (await missing.compose(['logs', '--no-log-prefix', 'migrate'])).stdout;
    expect(logs).toContain('/etc/neburyx/neburyx.yaml');
    expect(logs).toContain('cannot be read');

    const copied = await newStack();
    expect((await copied.up()).code).toBe(0);
    const listed = sourcesResponseSchema.parse(await (await fetch(`${copied.url}/v1/sources`)).json());
    expect(listed.items).toEqual([]);
  });

  it('stops the migrate service, before the api starts, when the mapping switches the AI preview on and the profile is not set', async () => {
    const stack = await newStack({ mapping: { text: 'sources: []\nai:\n  preview: true\n' } });
    expect((await stack.compose(['up', '--wait', '--wait-timeout', '60'])).code).not.toBe(0);
    expect((await stack.compose(['logs', '--no-log-prefix', 'migrate'])).stdout).toContain('NEBURYX_PROFILE=enterprise is not set');
    expect((await stack.compose(['ps', '--all', '--format', '{{.Service}} {{.State}}'])).stdout).not.toMatch(/^api running/m);
  });

  it('passes the cache setting and the connect limit that are set to the api, and the connect limit to migrate, and starts', async () => {
    const stack = await newStack({ settings: { NEBURYX_AI_CACHE: 'off', NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: '15000' } });
    expect((await stack.up()).code).toBe(0);
    const inApi = (await stack.compose(['exec', '-T', 'api', 'env'])).stdout;
    expect(inApi).toContain('NEBURYX_AI_CACHE=off');
    expect(inApi).toContain('NEBURYX_DATABASE_CONNECT_TIMEOUT_MS=15000');
    const config = JSON.parse((await stack.compose(['config', '--format', 'json'])).stdout) as { services: Record<string, { environment: Record<string, string> }> };
    expect(config.services['migrate']?.environment['NEBURYX_DATABASE_CONNECT_TIMEOUT_MS']).toBe('15000');
    expect(config.services['migrate']?.environment).not.toHaveProperty('NEBURYX_AI_CACHE');
  });

  it('stops the api with the setting named when a setting has a value it does not accept', async () => {
    const stack = await newStack({ settings: { NEBURYX_READINESS_LIMIT_MS: '1' } });
    expect((await stack.compose(['up', '--wait', '--wait-timeout', '60'])).code).not.toBe(0);
    expect((await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout).toContain('NEBURYX_READINESS_LIMIT_MS');
  });

  it('starts the AI extension with only a provider key in source.env: the migrate service applies the extension migrations, the stack is ready and reports the Community edition', async () => {
    await withSourceEnv('NEBURYX_ASK_API_KEY=not-a-real-key\n', async () => {
      const stack = await newStack({ settings: { NEBURYX_ASK_ENABLED: 'off' } });
      const up = await stack.up();
      const logs = up.code === 0 ? '' : (await stack.compose(['logs', '--no-log-prefix', 'migrate', 'api'])).stdout;
      expect(up.code, logs).toBe(0);
      const tables = await stack.psql("select count(*) from information_schema.tables where table_name in ('summary_runs', 'assistant_runs', 'assistant_threads', 'assistant_turns', 'assistant_investigation_epochs', 'assistant_thread_clears')");
      expect(tables.stdout.trim()).toBe('6');
      const me = (await (await fetch(`${stack.url}/v1/me`)).json()) as { edition: string };
      expect(me.edition).toBe('community');
      expect((await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout).not.toContain('not-a-real-key');
    });
  });

  it('starts with a sign-in mode and, on the loopback port it publishes, refuses every person and any other name than the one the mapping gives, and invites and lists grants from the host', async () => {
    const key = randomBytes(32).toString('base64');
    await withSourceEnv(`AUTHENTICATOR_KEY=${key}\n`, async () => {
      const stack = await newStack({ mapping: { text: "auth: { mode: user_based, totp_key_env: AUTHENTICATOR_KEY }\nserver: { public_url: 'http://localhost:8080' }\nsources: []\n" } });
      const up = await stack.up();
      expect(up.code, up.code === 0 ? '' : (await stack.compose(['logs', '--no-log-prefix', 'migrate', 'api'])).stdout).toBe(0);
      expect((await getUnderHost(`${stack.url}/v1/me`, 'localhost:8080')).status).toBe(401);
      expect((await getUnderHost(`${stack.url}/v1/me`, 'other.example')).status).toBe(403);
      const invited = await stack.compose(['exec', '-T', 'api', 'node', 'entrypoint.mjs', 'admin', 'invite', '--role', 'administrator', 'first.admin']);
      expect(invited.code, invited.stderr).toBe(0);
      expect(invited.stdout).toMatch(/^http:\/\/localhost:8080\/invite#t=[A-Za-z0-9_-]{43}$/m);
      const run = (...args: string[]) => stack.compose(['exec', '-T', 'api', 'node', 'entrypoint.mjs', ...args]);
      const listed = await run('grants');
      expect(listed.code, listed.stderr).toBe(0);
      const wrong = await run('grant');
      expect(wrong.code).toBe(2);
      expect(wrong.stderr).toContain('usage: neburyx grant');
      const refused = await run('grant', 'first.admin', 'no-such-source');
      expect(refused.code).toBe(1);
      expect(refused.stderr.trim().split('\n')).toHaveLength(1);
      const logs = (await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout;
      expect(logs).toContain('identity.cleartext_in_container');
      expect(logs).not.toContain(key);
    });
  });

  it('applies no extension migration when no provider key is given and the agent is off', async () => {
    const stack = await newStack({ settings: { NEBURYX_AGENT_ENABLED: 'off' } });
    expect((await stack.up()).code).toBe(0);
    const tables = await stack.psql("select count(*) from information_schema.tables where table_name in ('summary_runs', 'assistant_runs', 'assistant_threads', 'assistant_turns', 'assistant_investigation_epochs', 'assistant_thread_clears')");
    expect(tables.stdout.trim()).toBe('0');
  });

  it('applies the extension migrations when no provider key is given and the agent setting is unset, since the agent is on by default', async () => {
    const stack = await newStack();
    expect((await stack.up()).code).toBe(0);
    const tables = await stack.psql("select count(*) from information_schema.tables where table_name in ('summary_runs', 'assistant_runs', 'assistant_threads', 'assistant_turns', 'assistant_investigation_epochs', 'assistant_thread_clears')");
    expect(tables.stdout.trim()).toBe('6');
  });

  it('starts without a source.env, and logs that the source has no credentials without logging a value', async () => {
    expect(existsSync(SOURCE_ENV_FILE)).toBe(false);
    const stack = await newStack({ mapping: { text: SOURCE_MAPPING } });
    expect((await stack.up()).code).toBe(0);
    await vi.waitFor(async () => expect((await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout).toContain('source.credentials_missing'), { timeout: 60_000, interval: 1000 });
    expect((await stack.compose(['exec', '-T', 'api', 'env'])).stdout).not.toContain('COMPOSE_TEST_USER');
  });

  it('lists a source of the mounted mapping, and hands the variables of source.env to the api without any value in a committed file or in the logs', async () => {
    const user = `user-${randomBytes(6).toString('hex')}`;
    const password = `pw-${randomBytes(12).toString('hex')}`;
    await withSourceEnv(`COMPOSE_TEST_USER=${user}\nCOMPOSE_TEST_PASSWORD=${password}\n`, async () => {
      const stack = await newStack({ mapping: { text: SOURCE_MAPPING } });
      expect((await stack.up()).code).toBe(0);
      const live = (await stack.compose(['exec', '-T', 'api', 'env'])).stdout;
      expect(live).toContain('NEBURYX_CONFIG=/etc/neburyx/neburyx.yaml');
      expect(live).toContain(`COMPOSE_TEST_USER=${user}`);
      expect(live).toContain(`COMPOSE_TEST_PASSWORD=${password}`);
      const listed = sourcesResponseSchema.parse(await (await fetch(`${stack.url}/v1/sources`)).json());
      expect(listed.items.map((item) => item.id)).toEqual(['compose-source']);
      const logs = (await stack.compose(['logs', '--no-log-prefix', 'api'])).stdout;
      expect(logs).not.toContain(password);
      expect(logs).not.toContain(user);
      expect(logs).not.toContain('source.credentials_missing');
      for (const file of [composeFile, join(repository, 'deploy/compose/.env.example'), join(repository, 'deploy/compose/config/neburyx.example.yaml')]) {
        expect(readFileSync(file, 'utf8')).not.toContain(password);
      }
    });
  });

  it('reads the mapping from the folder NEBURYX_CONFIG_DIR names, mounted read-only', async () => {
    const stack = await newStack({ mapping: { text: SOURCE_MAPPING } });
    expect((await stack.up()).code).toBe(0);
    expect(await dockerOk(['inspect', '--format', '{{range .Mounts}}{{.Destination}} {{.Source}} {{.RW}}\n{{end}}', await stack.containerId('api')])).toMatch(/^\/etc\/neburyx \S+ false$/m);
    const written = await stack.compose(['exec', '-T', 'api', 'sh', '-c', 'touch /etc/neburyx/written']);
    expect(written.code).not.toBe(0);
    expect(sourcesResponseSchema.parse(await (await fetch(`${stack.url}/v1/sources`)).json()).items).toHaveLength(1);
  });

  it('is kept out of git: the mapping a reader adds and source.env are ignored', () => {
    for (const path of ['deploy/compose/config/neburyx.yaml', 'deploy/compose/source.env']) {
      expect(() => execFileSync('git', ['check-ignore', '--quiet', path], { cwd: repository }), path).not.toThrow();
    }
  });

  it('is explained by the settings example and the README: the config folder, NEBURYX_CONFIG_DIR, source.env, its mode and the Compose version it needs', () => {
    for (const file of ['.env.example', 'README.md']) {
      const text = readFileSync(join(repository, 'deploy/compose', file), 'utf8');
      for (const word of ['config/neburyx.yaml', 'NEBURYX_CONFIG_DIR', 'source.env', '0600', '2.24']) expect(text, `${file}: ${word}`).toContain(word);
    }
  });
});

/** What `compose port` prints for a port that is exposed but not published: the host part differs between Compose versions (`:0` on v2.38.2 and v5.6.0, `invalid IP:0` on v5.1.3); the host port is 0 or the line is empty. */
const NO_HOST_PORT = /^(|.*:0)$/;

describe('the published ports', () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await newStack();
    const result = await stack.up();
    expect(result.code, result.stderr).toBe(0);
  });

  const bindings = z.record(z.string(), z.array(z.object({ HostIp: z.string(), HostPort: z.string() })).nullable());

  it('binds the api port to 127.0.0.1 only, so the machine\u2019s other addresses are refused', async () => {
    const raw = await dockerOk(['inspect', '--format', '{{json .HostConfig.PortBindings}}', await stack.containerId('api')]);
    const published = Object.values(bindings.parse(JSON.parse(raw))).flatMap((list) => list ?? []);
    expect(published).toEqual([{ HostIp: '127.0.0.1', HostPort: String(stack.port) }]);

    const external = Object.values(networkInterfaces())
      .flatMap((list) => list ?? [])
      .find((entry) => entry.family === 'IPv4' && !entry.internal);
    if (external === undefined) return;
    await expect(fetch(`http://${external.address}:${stack.port}/healthz`, { signal: AbortSignal.timeout(5000) })).rejects.toThrow();
  });

  it('publishes nothing for the db service', async () => {
    const raw = await dockerOk(['inspect', '--format', '{{json .HostConfig.PortBindings}}', await stack.containerId('db')]);
    expect(Object.values(bindings.parse(JSON.parse(raw))).flatMap((list) => list ?? [])).toEqual([]);
    const found = await stack.compose(['port', 'db', '5432']);
    expect(found.stdout.trim()).toMatch(NO_HOST_PORT);
  });
});

describe('the credentials of each service', () => {
  let stack: Stack;

  beforeAll(async () => {
    stack = await newStack({ overrides: [fileURLToPath(new URL('./fixtures/connection-log.yaml', import.meta.url))] });
    const result = await stack.up();
    expect(result.code, result.stderr).toBe(0);
  });

  it('gives the api container the app role\u2019s connection string and no migration or superuser secret', async () => {
    const id = await stack.containerId('api');
    const inspected = await dockerOk(['inspect', '--format', '{{json .Config.Env}}', id]);
    const live = (await stack.compose(['exec', '-T', 'api', 'env'])).stdout;
    for (const text of [inspected, live]) {
      expect(text).toContain('DATABASE_URL=postgres://neburyx_app:');
      expect(text).not.toContain(stack.passwords.NEBURYX_DB_MIGRATION_PASSWORD);
      expect(text).not.toContain(stack.passwords.NEBURYX_DB_ADMIN_PASSWORD);
      expect(text).not.toContain('DATABASE_MIGRATION_URL');
      expect(text).not.toContain('neburyx_migrate');
    }
  });

  it('keeps export files in a volume at /data/exports, owned by the node user with mode 0700, and the api can write there', async () => {
    const mount = (await stack.compose(['exec', '-T', 'api', 'sh', '-c', 'stat -c "%a %U" /data/exports && touch /data/exports/.probe && rm /data/exports/.probe && echo writable'])).stdout.trim().split('\n');
    expect(mount).toEqual(['700 node', 'writable']);
    const id = await stack.containerId('api');
    expect(await dockerOk(['inspect', '--format', '{{range .Mounts}}{{.Destination}} {{.Type}}\n{{end}}', id])).toContain('/data/exports volume');
  });

  it('shows in the connection log that migrate used the migration role and api the app role', async () => {
    const log = (await stack.compose(['logs', '--no-log-prefix', 'db'])).stdout;
    const users = new Set([...log.matchAll(/connection authorized: user=(\S+)/g)].map((match) => match[1]));
    expect(users.has('neburyx_migrate')).toBe(true);
    expect(users.has('neburyx_app')).toBe(true);
    expect([...users].filter((user) => user !== 'neburyx_migrate' && user !== 'neburyx_app' && user !== 'postgres')).toEqual([]);
  });

  it('refuses the app role both a new table and a change to an existing one', async () => {
    const created = await stack.psql('CREATE TABLE created_by_app (id integer)', 'neburyx_app');
    expect(created.code).not.toBe(0);
    expect(created.stderr).toMatch(/permission denied/);
    const altered = await stack.psql('ALTER TABLE deployment ADD COLUMN added_by_app integer', 'neburyx_app');
    expect(altered.code).not.toBe(0);
    expect(altered.stderr).toMatch(/must be owner/);
  });
});

describe('an upgrade by changing the image tag', () => {
  async function imageOf(stack: Stack, service: string): Promise<string> {
    return dockerOk(['inspect', '--format', '{{.Config.Image}}', await stack.containerId(service)]);
  }

  async function localUser(stack: Stack): Promise<string> {
    return (await stack.psql("SELECT id || ' ' || created_at FROM users WHERE issuer = 'local'")).stdout.trim();
  }

  it('runs the new migration before the new api starts, with nothing but docker compose up, and keeps the data', async () => {
    const stack = await newStack();
    expect((await stack.up()).code).toBe(0);
    const before = await localUser(stack);
    expect(before).not.toBe('');
    expect((await stack.psql("SELECT to_regclass('upgrade_marker')")).stdout.trim()).toBe('');

    stack.setTag(TAG_B);
    const recorder = await stack.record();
    recorders.push(recorder);
    const marker = Date.now() * 1e6;
    const issued = stack.commands.length;
    const upgrade = await stack.up();
    expect(upgrade.code, upgrade.stderr).toBe(0);

    expect(stack.commands.slice(issued).map((command) => command[0])).toEqual(['up']);
    expect(await imageOf(stack, 'migrate')).toBe(`${IMAGE}:${TAG_B}`);
    expect(await imageOf(stack, 'api')).toBe(`${IMAGE}:${TAG_B}`);
    await recorder.sync();
    const events = recorder.since(marker);
    await recorder.stop();
    const migrated = events.find((event) => serviceOf(event) === 'migrate' && event.Action === 'die' && event.Actor.Attributes['image'] === `${IMAGE}:${TAG_B}`);
    const serving = events.find((event) => serviceOf(event) === 'api' && event.Action === 'start' && event.Actor.Attributes['image'] === `${IMAGE}:${TAG_B}`);
    expect(migrated?.Actor.Attributes['exitCode']).toBe('0');
    expect(migrated?.timeNano).toBeLessThan(serving?.timeNano ?? 0);

    expect((await stack.psql('SELECT count(*) FROM upgrade_marker')).stdout.trim()).toBe('1');
    expect(await localUser(stack)).toBe(before);
    const ready = await fetch(`${stack.url}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({ status: 'ready', checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 }, auditPartitions: { usable: 3, status: 'ok' }, auditRetention: { status: 'off', blockedMonths: null } });
  });

  /** Puts the database back to before the migration of the recorded type rules: the table and its line of the history. */
  async function takeRecordTableBack(stack: Stack): Promise<void> {
    const taken = await stack.psql("DROP TABLE recorded_type_rules; DELETE FROM kysely_migration WHERE name >= '0050'", 'neburyx_migrate');
    expect(taken.code, taken.stderr).toBe(0);
  }

  const readyzOf = async (stack: Stack): Promise<{ readonly status: number; readonly migrations: string }> => {
    const response = await fetch(`${stack.url}/readyz`);
    return { status: response.status, migrations: ((await response.json()) as { checks: { migrations: string } }).checks.migrations };
  };

  it('starts a new api before migrate on a database without the table of the record, and is ready after migrate without a restart', async () => {
    const stack = await newStack();
    expect((await stack.up()).code).toBe(0);
    expect((await stack.compose(['stop', 'api'])).code).toBe(0);
    await takeRecordTableBack(stack);

    const started = await stack.compose(['up', '-d', '--no-deps', '--force-recreate', 'api']);
    expect(started.code, started.stderr).toBe(0);
    await vi.waitFor(async () => expect(await readyzOf(stack)).toEqual({ status: 503, migrations: 'pending' }), { timeout: 60_000, interval: 1000 });
    const api = await stack.containerId('api');
    const running = () => dockerOk(['inspect', '--format', '{{.State.StartedAt}} {{.RestartCount}}', api]);
    const before = await running();

    const migrated = await stack.compose(['run', '--rm', '--no-deps', 'migrate']);
    expect(migrated.code, migrated.stderr).toBe(0);

    await vi.waitFor(async () => expect(await readyzOf(stack)).toEqual({ status: 200, migrations: 'ok' }), { timeout: 60_000, interval: 1000 });
    expect([await stack.containerId('api'), await running()]).toEqual([api, before]);
  });

  it('refuses a file with a type rule before migrate on a database without the table of the record, saying to run it', async () => {
    const mapping = stringify({ auth: { mode: 'user_based', totp_key_env: 'AUTHENTICATOR_KEY' }, server: { public_url: 'http://localhost:8080' }, sources: [baseSource({ hidden_types: { viewer: { entities: ['node_a'] } } })] }, { aliasDuplicateObjects: false });
    await withSourceEnv(`AUTHENTICATOR_KEY=${randomBytes(32).toString('base64')}\n`, async () => {
      const stack = await newStack({ mapping: { text: mapping } });
      const migrated = await stack.compose(['run', '--rm', 'migrate']);
      expect(migrated.code, migrated.stderr).toBe(0);
      await takeRecordTableBack(stack);

      const refused = await stack.compose(['run', '--rm', '--no-deps', '-T', 'api']);

      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain('the mapping file has type rules and the database schema is behind this version: run neburyx migrate first');
      expect((await stack.psql('SELECT count(*) FROM deployment')).stdout.trim()).toBe('0');
    });
  });

  it('stops at a failing migration without starting the new api, leaves the database as it was, and recovers on the working image', async () => {
    const stack = await newStack();
    expect((await stack.up()).code).toBe(0);
    const before = await localUser(stack);

    stack.setTag(TAG_C);
    const recorder = await stack.record();
    recorders.push(recorder);
    const marker = Date.now() * 1e6;
    const failed = await stack.compose(['up', '--wait', '--wait-timeout', '60']);
    expect(failed.code).not.toBe(0);
    expect(await dockerOk(['inspect', '--format', '{{.State.ExitCode}}', await stack.containerId('migrate')])).not.toBe('0');
    await recorder.sync();
    const events = recorder.since(marker);
    await recorder.stop();
    expect(events.filter((event) => serviceOf(event) === 'api' && event.Action === 'start' && event.Actor.Attributes['image'] === `${IMAGE}:${TAG_C}`)).toEqual([]);
    expect(await dockerOk(['inspect', '--format', '{{.State.Running}}', await stack.containerId('api')])).toBe('false');
    expect((await stack.psql("SELECT to_regclass('half_done')")).stdout.trim()).toBe('');
    expect(await localUser(stack)).toBe(before);

    stack.setTag(TAG_A);
    const recovered = await stack.up();
    expect(recovered.code, recovered.stderr).toBe(0);
    expect((await fetch(`${stack.url}/readyz`)).status).toBe(200);
    expect(await localUser(stack)).toBe(before);
  });
});
