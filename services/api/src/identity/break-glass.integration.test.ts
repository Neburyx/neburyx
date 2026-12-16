import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANONYMOUS_ACTOR_ID, localLoginResponseSchema, SYSTEM_ACTOR_ID, type ExtensionCommandTerminal, type IdentityMode } from '@neburyx/contracts';
import { createIdentityExtension } from '../testing/identity-build.js';
import { createHashingQueue, createMemorySignInThrottle, openSecret, totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import type { StartIo } from '../start.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { createAppStore } from '../app-store.js';
import { CommandPromptClosedError } from '../profile/command-terminal.js';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { HOST, PUBLIC_ORIGIN } from '../testing/sign-in-browser.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, TOTP_KEY_ENV, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const SIGN_IN = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const PASSWORD = 'synthetic quartz harbour lantern';
const NAME = 'emergency.admin';

const folder = mkdtempSync(join(tmpdir(), 'nbx-break-glass-'));
let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  rmSync(webRoot, { recursive: true, force: true });
  clearRegisteredExtension();
});

let files = 0;
function mappingFile(mode: IdentityMode, keyed = true, server: Readonly<Record<string, unknown>> = {}, more: Readonly<Record<string, unknown>> = {}): string {
  const path = join(folder, `${(files += 1)}.yaml`);
  const auth = mode === 'sso' ? authBlockOf('sso', { ...(keyed ? { totp_key_env: TOTP_KEY_ENV } : {}), ...more }) : mode === 'user_based' ? USER_BASED : undefined;
  writeFileSync(path, stringify({ sources: [], ...(auth === undefined ? {} : { auth, server: { public_url: PUBLIC_ORIGIN, ...server } }) }));
  return path;
}

async function installed(mode: IdentityMode = 'sso'): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const env = { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: mappingFile(mode) };
  expect((await runInProcess(env, SHIPPED, SIGN_IN)).code).toBe(0);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize(mode);
  } finally {
    await store.close();
  }
  return database;
}

/** The key the command printed, as an authenticator app would read it. */
function keyOf(printed: string): Buffer {
  const text = /secret=([A-Z2-7]+)/.exec(printed)?.[1] ?? '';
  let held = 0;
  let bits = 0;
  const bytes: number[] = [];
  for (const letter of text) {
    held = ((held << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((held >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** What a creation or replacement prints, line by line: the key block, then the one line that says it is done. */
function printedLines(stdout: string): readonly string[] {
  const lines = stdout.split('\n');
  expect(lines.slice(0, 3)).toEqual(['Add this key to an authenticator app:', expect.stringMatching(/^ {2}([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/), expect.stringMatching(/^ {2}otpauth:\/\/totp\//)]);
  return lines.slice(3);
}

interface Script {
  readonly name?: string;
  readonly passwords?: readonly string[];
  /** A code to type in place of the current one; `undefined` types the current one. */
  readonly codes?: readonly (string | undefined)[];
  /** The question at which the input ends. */
  readonly endsAt?: RegExp;
}

interface Run {
  readonly code: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  readonly asked: readonly string[];
  readonly typedCodes: readonly string[];
}

interface Given {
  readonly mode?: IdentityMode;
  readonly keyed?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly script?: Script;
  readonly terminal?: false;
}

async function breakGlass(database: TestDatabase, args: readonly string[] = ['create'], { mode = 'sso', keyed = true, env = TOTP_ENVIRONMENT, script = {}, terminal }: Given = {}): Promise<Run> {
  let stdout = '';
  let stderr = '';
  const asked: string[] = [];
  const typedCodes: string[] = [];
  const passwords = [...(script.passwords ?? [PASSWORD, PASSWORD])];
  const codes = [...(script.codes ?? [undefined])];
  const answer = (question: string, reply: () => string): Promise<string> => {
    asked.push(question);
    if (script.endsAt?.test(question) === true) return Promise.reject(new CommandPromptClosedError());
    return Promise.resolve(reply());
  };
  const scripted: ExtensionCommandTerminal = {
    ask: (question) =>
      answer(question, () => {
        if (question.startsWith('Sign-in name')) return script.name ?? NAME;
        const code = codes.shift() ?? totpCode(keyOf(stdout), totpStepAt(new Date()));
        typedCodes.push(code);
        return code;
      }),
    askSecret: (question) => answer(question, () => passwords.shift() ?? ''),
  };
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const environment = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile(mode, keyed), ...SSO_SECRET_ENV, ...env };
  const code = await runExtensionCommand(['admin', 'break-glass', ...args], environment, io, SIGN_IN.extensionLoader, terminal === false ? {} : { terminal: scripted });
  return { code, stdout, stderr, asked, typedCodes };
}

const stored = async (database: TestDatabase) => ({
  users: await rows(database.ownerUrl, 'SELECT id, issuer, subject, login_name, display_name, email, role, status, break_glass FROM users WHERE break_glass'),
  credentials: await rows(database.ownerUrl, 'SELECT user_id, password_hash, totp_enrolled_at, totp_last_step, password_changed_at, credential_version, failed_attempts, locked_until FROM local_credentials'),
  events: await rows(database.ownerUrl, "SELECT actor_id, actor_role, action, result, resource_type, resource_ref, detail FROM audit_events WHERE action LIKE 'user.break_glass%'"),
});

const nothing = { users: [], credentials: [], events: [] };

describe('creating the break-glass account', () => {
  it('asks for a name, a password and a code of the key it shows, then stores one Administrator with its event', async () => {
    const database = await installed();
    const before = totpStepAt(new Date());

    const run = await breakGlass(database, ['create'], { script: { name: 'Emergency.Admin' } });

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.asked).toEqual(['Sign-in name: ', 'Password: ', 'Password again: ', 'Code from the app: ']);
    expect(run.stdout).toMatch(/^Add this key to an authenticator app:\n {2}([A-Z2-7]{4} ){7}[A-Z2-7]{4}\n {2}otpauth:\/\/totp\//);
    const { users, credentials, events } = await stored(database);
    const id = users[0]?.['id'];
    expect(users).toEqual([{ id, issuer: 'local', subject: id, login_name: NAME, display_name: 'Emergency administrator', email: null, role: 'administrator', status: 'active', break_glass: true }]);
    expect(credentials).toMatchObject([{ user_id: id, password_hash: expect.stringMatching(/^\$argon2id\$/), totp_enrolled_at: expect.any(Date), password_changed_at: expect.any(Date), credential_version: 1, failed_attempts: 0, locked_until: null }]);
    // the step stored as used is the one of the code that confirmed
    const secret = keyOf(run.stdout);
    const used = Number(credentials[0]?.['totp_last_step']);
    expect([totpCode(secret, used), used >= before - 1]).toEqual([run.typedCodes[0], true]);
    const [kept] = await rows(database.ownerUrl, 'SELECT totp_secret FROM local_credentials');
    expect(openSecret(Buffer.from(TOTP_ENVIRONMENT[TOTP_KEY_ENV], 'base64'), kept?.['totp_secret'] as Buffer, { use: 'credential', bound: [String(id)] })).toEqual(secret);
    expect(events).toEqual([{ actor_id: SYSTEM_ACTOR_ID, actor_role: 'system', action: 'user.break_glass.create', result: 'success', resource_type: 'user', resource_ref: id, detail: null }]);
    const secrets = [PASSWORD, ...run.typedCodes, /secret=([A-Z2-7]+)/.exec(run.stdout)?.[1] ?? 'no key'];
    const written = JSON.stringify([events, run.stderr, users]);
    for (const secret of secrets) expect(written).not.toContain(secret);
    expect(run.stdout).not.toContain(PASSWORD);
  });

  it('says on stdout, as its last line, that the account is created, and nothing on stderr', async () => {
    const database = await installed();

    const run = await breakGlass(database, ['create'], { script: { name: 'Emergency.Admin' } });

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(printedLines(run.stdout)).toEqual([`The break-glass account ${NAME} is created.`, '']);
  });

  it.each([
    ['user-based sign-in', 'user_based', {}, 'the break-glass account is for single sign-on: set auth.mode to sso\n'],
    ['no sign-in mode', 'none', {}, 'the break-glass account is for single sign-on: set auth.mode to sso\n'],
    ['no key setting', 'sso', { keyed: false }, 'auth.totp_key_env must name a variable that holds 32 bytes in base64\n'],
    ['an unset key variable', 'sso', { env: {} }, 'auth.totp_key_env must name a variable that holds 32 bytes in base64\n'],
    ['no interactive terminal', 'sso', { terminal: false }, 'this command asks for a password: run it in an interactive terminal\n'],
    ['a name that cannot be one', 'sso', { script: { name: 'no spaces here' } }, 'a sign-in name is 3 to 64 of the letters a to z, digits and . _ @ -\n'],
  ] as const)('is refused with %s, saving nothing', async (_what, mode, given: Given, sentence) => {
    const database = await installed(mode);

    const run = await breakGlass(database, ['create'], { mode, ...given });

    expect([run.code, run.stderr, run.stdout]).toEqual([1, sentence, '']);
    // with no mode the sign-in tables are not made
    expect(mode === 'none' ? await rows(database.ownerUrl, 'SELECT 1 FROM users WHERE break_glass') : await stored(database)).toEqual(mode === 'none' ? [] : nothing);
  });

  it('as built, asks and writes nothing where its input is not a terminal, and takes joined arguments for none', async () => {
    const database = await installed();
    const env = { PATH: process.env['PATH'] ?? '', DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile('sso'), ...SSO_SECRET_ENV, ...TOTP_ENVIRONMENT };
    // the image's entry point gives the built command its sign-in code; this file does the same
    const entry = join(folder, `${(files += 1)}.mjs`);
    const moduleOf = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
    writeFileSync(entry, `import { registerProfileExtension } from ${moduleOf('../../dist/profile/extension.js')};
      registerProfileExtension({ load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => (await import(${moduleOf('../../../../ee/auth/dist/index.js')})).createIdentityExtension() });
      await import(${moduleOf('../../dist/cli.js')});`);
    const built = (...args: string[]) =>
      new Promise<{ readonly code: unknown; readonly stdout: string; readonly stderr: string }>((resolve) => {
        const child = execFile(process.execPath, [entry, 'admin', 'break-glass', ...args], { env }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
        child.stdin?.end(`${NAME}\n${PASSWORD}\n${PASSWORD}\n`);
      });

    expect(await built('create')).toEqual({ code: 1, stdout: '', stderr: 'this command asks for a password: run it in an interactive terminal\n' });
    expect(await built('create --replace')).toMatchObject({ code: 2 });
    expect(await stored(database)).toEqual(nothing);
  });

  it('is refused where the account exists, or an active local account holds the name', async () => {
    const database = await installed();
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES (gen_random_uuid(), 'local', 'left.over', $1, 'Sample Person', 'viewer')`, [NAME]);
    const held = await breakGlass(database);
    expect([held.code, held.stderr, held.asked]).toEqual([1, 'an account already has this sign-in name\n', ['Sign-in name: ']]);

    expect((await breakGlass(database, ['create'], { script: { name: 'other.admin' } })).code).toBe(0);
    const again = await breakGlass(database, ['create'], { script: { name: 'third.admin' } });

    expect([again.code, again.stderr, again.asked]).toEqual([1, 'the break-glass account already exists\n', []]);
    expect((await stored(database)).users).toHaveLength(1);
  });

  it.each([[[]], [['remove']], [['create', 'extra']], [['create', '--force']]])('answers the arguments %j with its usage', async (args) => {
    const database = await installed();

    const run = await breakGlass(database, args);

    expect([run.code, run.stderr]).toEqual([2, 'usage: neburyx admin break-glass <create [--replace] | unlock>\n']);
    expect(await stored(database)).toEqual(nothing);
  });

  it.each([
    ['three passwords that the rule refuses', { passwords: ['short', 'password1234', 'x'.repeat(129)] }, 'no password was set, so nothing was saved\n', 'at least 12 characters\nthis password is too common\nthe password may have at most 128 characters\n'],
    ['three pairs that differ', { passwords: [PASSWORD, `${PASSWORD}1`, PASSWORD, `${PASSWORD}2`, PASSWORD, `${PASSWORD}3`] }, 'no password was set, so nothing was saved\n', 'the two passwords differ\n'],
    ['three wrong codes', { codes: ['no code', 'abc', '12345'] }, 'the authenticator was not confirmed, so nothing was saved\n', 'that code is not the current one\n'],
    ['input that ends at the password', { endsAt: /^Password:/ }, 'the input was closed before an answer was given\n', ''],
    ['an interrupt at the code', { endsAt: /^Code/ }, 'the input was closed before an answer was given\n', ''],
  ] as const)('saves nothing after %s', async (_what, script: Script, sentence, said) => {
    const database = await installed();

    const run = await breakGlass(database, ['create'], { script });

    expect([run.code, run.stderr]).toEqual([1, sentence]);
    expect(run.stdout).toContain(said);
    expect(await stored(database)).toEqual(nothing);
  });

  it('takes a password on the third try and a code on the third try', async () => {
    const database = await installed();

    const run = await breakGlass(database, ['create'], { script: { passwords: ['short', PASSWORD, 'different words here', PASSWORD, PASSWORD], codes: ['no code', '12345', undefined] } });

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect((await stored(database)).users).toHaveLength(1);
  });

  it('makes one account of two creations at once', async () => {
    const database = await installed();

    const runs = await Promise.all([breakGlass(database, ['create'], { script: { name: 'first.admin' } }), breakGlass(database, ['create'], { script: { name: 'second.admin' } })]);

    expect(runs.map((run) => run.code).sort()).toEqual([0, 1]);
    expect(runs.find((run) => run.code === 1)?.stderr).toBe('the break-glass account already exists\n');
    const { users, credentials, events } = await stored(database);
    expect([users.length, credentials.length, events.length]).toEqual([1, 1, 1]);
  });

  it('saves nothing when its event cannot be stored', async () => {
    const database = await installed();
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);

    const run = await breakGlass(database);

    expect(run.code).toBe(1);
    expect(run.stderr).not.toContain(PASSWORD);
    expect(await stored(database)).toEqual(nothing);
  });
});

describe('a start with single sign-on and the break-glass key', () => {
  async function start(database: TestDatabase, keyed: boolean, env: Readonly<Record<string, string>>) {
    const started = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile('sso', keyed), ...SSO_SECRET_ENV, ...env }, undefined, SIGN_IN);
    if (started.result.exitCode === 0) await stopApi(started.result);
    return { code: started.result.exitCode, stderr: started.stderr };
  }

  const otherKey = Buffer.alloc(32, 9).toString('base64');

  it('takes no key, a key and no account, and the key of the account', async () => {
    const database = await installed();
    expect((await start(database, false, {})).code).toBe(0);
    expect((await start(database, true, TOTP_ENVIRONMENT)).code).toBe(0);
    expect((await breakGlass(database)).code).toBe(0);

    expect(await start(database, true, TOTP_ENVIRONMENT)).toEqual({ code: 0, stderr: '' });
  });

  it('is refused by a key variable that holds no key, naming the setting and no value', async () => {
    const database = await installed();

    const started = await start(database, true, { [TOTP_KEY_ENV]: 'not-a-key' });

    expect(started).toEqual({ code: 1, stderr: 'invalid configuration: the variable auth.totp_key_env names must hold 32 bytes in base64\n' });
  });

  it.each([
    ['no key setting', false, TOTP_ENVIRONMENT, 'invalid configuration: auth.totp_key_env is required where the break-glass account exists\n'],
    ['another key', true, { [TOTP_KEY_ENV]: otherKey }, 'invalid configuration: the key in the variable auth.totp_key_env names does not open the authenticator of the break-glass account\n'],
  ] as const)('is refused with an account and %s', async (_what, keyed, env: Readonly<Record<string, string>>, sentence) => {
    const database = await installed();
    expect((await breakGlass(database)).code).toBe(0);

    expect(await start(database, keyed, env)).toEqual({ code: 1, stderr: sentence });
  });
});

const LOGIN = '/v1/auth/local/login';
const MFA = '/v1/auth/local/mfa';
const SIGNED_IN = 'auth.break_glass.signin';

interface From {
  readonly address?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A browser at this address: it has asked for its proof, and posts with it. */
async function browserOf(app: FastifyInstance, { address = '127.0.0.1', headers: more = {} }: From = {}) {
  const facts = await app.inject({ url: '/v1/auth/sign-in', headers: { host: HOST, 'x-neburyx-proof-request': '1' } });
  const headers = { host: HOST, origin: PUBLIC_ORIGIN, cookie: String(facts.headers['set-cookie']).split(';', 1)[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']), ...more };
  const post = (url: string, payload: object, from = address) => app.inject({ method: 'POST', url, headers, payload, remoteAddress: from });
  const challengeFor = async (name: string, password = PASSWORD) => localLoginResponseSchema.parse((await post(LOGIN, { name, password })).json()).challenge;
  const send = (url: string, raw: unknown) => app.inject({ method: 'POST', url, headers: { ...headers, 'content-type': 'application/json' }, payload: typeof raw === 'string' ? raw : JSON.stringify(raw), remoteAddress: address });
  return { post, send, challengeFor, mfa: (challenge: string, typed: string, from?: string) => post(MFA, { challenge, code: typed }, from) };
}

/** An installation with single sign-on, its account and a running server; nothing answers at the provider's address. */
async function served({ server, identity, auth, logger }: { readonly server?: Readonly<Record<string, unknown>>; readonly identity?: Parameters<typeof createIdentityExtension>[0]; readonly auth?: Readonly<Record<string, unknown>>; readonly logger?: StartIo['logger'] } = {}) {
  const database = await installed();
  const run = await breakGlass(database);
  expect([run.code, run.stderr]).toEqual([0, '']);
  const secret = keyOf(run.stdout);
  // the limits are measured on a clock the test moves
  let clock = 0;
  const createThrottle: typeof createMemorySignInThrottle = (limits, report) => createMemorySignInThrottle(limits, report, () => clock);
  const pass = (ms = 10_001) => void (clock += ms);
  const build = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension({ createThrottle, ...identity }) } };
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile('sso', true, server, auth), ...SSO_SECRET_ENV, ...TOTP_ENVIRONMENT }, undefined, { ...build, ...(logger === undefined ? {} : { logger }) });
  if (result.exitCode !== 0) throw new Error(stderr);
  stops.push(() => stopApi(result));
  const app: FastifyInstance = result.app;
  /** A code not used yet: the account's creation used the step of its own moment. */
  const code = async (): Promise<string> => {
    await rows(database.ownerUrl, 'UPDATE local_credentials SET totp_last_step = NULL');
    return totpCode(secret, totpStepAt(new Date()));
  };
  const browser = (from?: From) => browserOf(app, from);
  const signIn = async (from?: From, password = PASSWORD) => {
    const person = await browser(from);
    // each sign-in of a test stands for one made later than the last
    pass();
    return person.mfa(await person.challengeFor(NAME, password), await code());
  };
  const events = () => rows(database.ownerUrl, "SELECT actor_id, actor_role, action, result, detail FROM audit_events WHERE action LIKE 'auth.%signin' ORDER BY at, action");
  const [account] = await rows(database.ownerUrl, 'SELECT id FROM users WHERE break_glass');
  return { app, database, code, browser, signIn, events, pass, secret, id: String(account?.['id']) };
}

const sessionIn = (header: unknown): string => [header].flat().map(String).find((line) => line.startsWith('nbx_session='))?.split(';', 1)[0] ?? '';

describe('signing in with the break-glass account', () => {
  it('opens a session with no provider running, records it with the address, and the session is like any other', async () => {
    const api = await served();

    const answer = await api.signIn();

    expect(answer.statusCode).toBe(204);
    expect(await api.events()).toEqual([{ actor_id: api.id, actor_role: 'administrator', action: SIGNED_IN, result: 'success', detail: { clientAddress: '127.0.0.1' } }]);
    const cookie = sessionIn(answer.headers['set-cookie']);
    const me = await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie } });
    expect(me.json()).toMatchObject({ principal: { id: api.id, role: 'administrator', displayName: 'Emergency administrator', localAccount: true } });

    const headers = { host: HOST, origin: PUBLIC_ORIGIN, cookie, 'x-neburyx-proof': String(me.headers['x-neburyx-proof']) };
    const changed = 'another synthetic phrase of some length';
    const change = await api.app.inject({ method: 'POST', url: '/v1/me/password', headers, payload: { currentPassword: PASSWORD, code: await api.code(), newPassword: changed } });
    expect(change.statusCode).toBe(204);

    const renewed = sessionIn(change.headers['set-cookie']);
    const again = await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie: renewed } });
    const out = await api.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { host: HOST, origin: PUBLIC_ORIGIN, cookie: renewed, 'x-neburyx-proof': String(again.headers['x-neburyx-proof']) } });
    expect(out.statusCode).toBe(204);
    expect((await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie: renewed } })).statusCode).toBe(401);
    expect((await api.signIn({ address: '192.0.2.8' }, changed)).statusCode).toBe(204);
  });

  it('records the address and trace ID of the code step, and no address anywhere else', async () => {
    const api = await served();
    const person = await api.browser({ address: '192.0.2.10' });

    const refused = await person.mfa(await person.challengeFor(NAME), 'no code', '192.0.2.11');
    api.pass();
    const signedIn = await person.mfa(await person.challengeFor(NAME), await api.code(), '192.0.2.12');

    expect([refused.statusCode, signedIn.statusCode]).toEqual([400, 204]);
    const all = () => rows(api.database.ownerUrl, 'SELECT action, result, trace_id, detail FROM audit_events ORDER BY at');
    await vi.waitFor(async () => expect((await all()).filter((event) => event['action'] === SIGNED_IN)).toHaveLength(2));
    const events = await all();
    expect(events.filter((event) => event['action'] === SIGNED_IN)).toEqual([
      { action: SIGNED_IN, result: 'refused', trace_id: refused.headers['x-trace-id'], detail: { clientAddress: '192.0.2.11' } },
      { action: SIGNED_IN, result: 'success', trace_id: signedIn.headers['x-trace-id'], detail: { clientAddress: '192.0.2.12' } },
    ]);
    expect(JSON.stringify(events.filter((event) => event['action'] !== SIGNED_IN))).not.toContain('192.0.2.');
  });

  it.each([
    ['directly, over IPv6', { address: '2001:db8::24' }, '2001:db8::24'],
    ['through a trusted proxy', { address: '10.0.0.5', headers: { 'x-forwarded-for': '203.0.113.24' } }, '203.0.113.24'],
    ['with a forwarding header from an untrusted hop', { address: '198.51.100.7', headers: { 'x-forwarded-for': '203.0.113.99' } }, '198.51.100.7'],
  ] as const)('records the address the request resolves to, %s', async (_what, from: From, expected) => {
    const api = await served({ server: { trusted_proxies: ['10.0.0.5'] } });
    const person = await api.browser(from);

    expect((await person.mfa(await person.challengeFor(NAME), 'no code')).statusCode).toBe(400);
    expect((await api.signIn({ ...from })).statusCode).toBe(204);

    await vi.waitFor(async () => expect(await api.events()).toHaveLength(2));
    expect((await api.events()).map((event) => [event['result'], event['detail']])).toEqual([['refused', { clientAddress: expected }], ['success', { clientAddress: expected }]]);
  });

  it('answers every other name as it answers an unknown one, at the same cost, and records them without an address', async () => {
    const queue = createHashingQueue();
    let hashed = 0;
    const api = await served({ identity: { hashing: { run: (work, signal) => ((hashed += 1), queue.run(work, signal)) } } });
    const [other] = await rows(api.database.ownerUrl, "INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES (gen_random_uuid(), 'local', 'left.over', 'left.over', 'Sample Person', 'administrator') RETURNING id");
    await rows(api.database.ownerUrl, 'INSERT INTO local_credentials (user_id, password_hash, totp_secret, totp_enrolled_at, password_changed_at) SELECT $1, password_hash, totp_secret, now(), now() FROM local_credentials', [other?.['id']]);

    const answers = [];
    for (const name of ['left.over', 'nobody.here']) {
      const person = await api.browser();
      api.pass();
      const before = hashed;
      const first = await person.post(LOGIN, { name, password: PASSWORD });
      const second = await person.mfa(localLoginResponseSchema.parse(first.json()).challenge, 'no code');
      answers.push({ statuses: [first.statusCode, second.statusCode], details: second.json<{ error: { details: unknown } }>().error.details, hashes: hashed - before });
    }

    expect(answers[0]).toEqual({ statuses: [200, 400], details: { reason: 'sign-in-failed' }, hashes: 1 });
    expect(answers[1]).toEqual(answers[0]);
    const refused = { actor_id: ANONYMOUS_ACTOR_ID, actor_role: null, action: 'auth.signin', result: 'refused', detail: null };
    await vi.waitFor(async () => expect(await api.events()).toEqual([refused, refused]));
    expect(await rows(api.database.ownerUrl, 'SELECT failed_attempts FROM local_credentials WHERE user_id = $1', [other?.['id']])).toEqual([{ failed_attempts: 0 }]);
  });

  it('accepts an authenticator code once', async () => {
    const api = await served();
    const code = await api.code();
    const signIn = async () => {
      api.pass();
      const person = await api.browser();
      return (await person.mfa(await person.challengeFor(NAME), code)).statusCode;
    };

    expect([await signIn(), await signIn()]).toEqual([204, 400]);
  });

  it('leaves no session when its event cannot be stored', async () => {
    const api = await served();
    await rows(api.database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${api.database.appRole}`);

    const answer = await api.signIn();

    expect([answer.statusCode, answer.json<{ error: { code: string } }>().error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await rows(api.database.ownerUrl, 'SELECT 1 FROM sessions')).toEqual([]);
  });

  it('is named in the public architecture as the one event that holds an address', () => {
    const text = readFileSync(fileURLToPath(new URL('../../../../docs/technical-architecture.md', import.meta.url)), 'utf8').replace(/\s+/g, ' ');
    expect(text).toContain('no raw PII but the client address of break-glass sign-ins');
    expect(text).toContain('audited with the client address it came from, the one raw piece of personal data the audit log holds');
  });
});

const refusalOf = (answer: Awaited<ReturnType<FastifyInstance['inject']>>) => {
  const { error } = answer.json<{ error: { code: string; details?: { reason?: string; retryAfterMs?: number } } }>();
  return [answer.statusCode, error.code, error.details?.reason, error.details?.retryAfterMs];
};

describe('how the break-glass sign-in is slowed', () => {
  it('admits one password step from an address in ten seconds, whatever the name, and no more limit but the total', async () => {
    const queue = createHashingQueue();
    let hashed = 0;
    const api = await served({ identity: { hashing: { run: (work, signal) => ((hashed += 1), queue.run(work, signal)) } } });
    const here = await api.browser();
    const elsewhere = await api.browser({ address: '192.0.2.9' });

    expect((await here.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(200);
    for (const name of [NAME, 'nobody.here']) expect(refusalOf(await here.post(LOGIN, { name, password: PASSWORD }))).toEqual([429, 'RATE_LIMITED', undefined, 10_000]);
    expect(hashed).toBe(1);
    expect((await elsewhere.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(200);
    // many addresses, one name: no limit of the name keeps the account out
    for (let host = 1; host <= 8; host += 1) {
      const person = await api.browser({ address: `198.51.100.${host}` });
      expect((await person.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(200);
    }
    api.pass();
    expect((await here.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(200);
  });

  it('keeps the limit on everybody', async () => {
    const api = await served({ auth: { sign_in_limits: { total: 10 } } });
    for (let host = 1; host <= 10; host += 1) {
      const person = await api.browser({ address: `198.51.100.${host}` });
      expect((await person.post(LOGIN, { name: 'nobody.here', password: PASSWORD })).statusCode).toBe(200);
    }

    const person = await api.browser({ address: '198.51.100.200' });
    expect(refusalOf(await person.post(LOGIN, { name: NAME, password: PASSWORD })).slice(0, 3)).toEqual([429, 'RATE_LIMITED', 'busy']);
  });

  it('never locks the account: after many failures the right password and code sign in', async () => {
    const api = await served();
    for (let failure = 0; failure < 12; failure += 1) expect((await api.signIn(undefined, 'a password that is not it')).statusCode).toBe(400);

    expect(await rows(api.database.ownerUrl, 'SELECT locked_until FROM local_credentials')).toEqual([{ locked_until: null }]);
    expect((await api.signIn()).statusCode).toBe(204);
  });

  it('slows its password change, one in ten seconds, with no lock', async () => {
    const api = await served();
    const cookie = sessionIn((await api.signIn()).headers['set-cookie']);
    const me = await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie } });
    const headers = { host: HOST, origin: PUBLIC_ORIGIN, cookie, 'x-neburyx-proof': String(me.headers['x-neburyx-proof']) };
    const change = async () => api.app.inject({ method: 'POST', url: '/v1/me/password', headers, payload: { currentPassword: 'a password that is not it', code: await api.code(), newPassword: 'another synthetic phrase of some length' } });

    expect(refusalOf(await change())).toEqual([400, 'INVALID_REQUEST', 'password-not-correct', undefined]);
    expect(refusalOf(await change())).toEqual([429, 'RATE_LIMITED', 'throttled', 10_000]);
    api.pass();
    expect(refusalOf(await change())).toEqual([400, 'INVALID_REQUEST', 'password-not-correct', undefined]);
    expect(await rows(api.database.ownerUrl, 'SELECT locked_until, failed_attempts FROM local_credentials')).toEqual([{ locked_until: null, failed_attempts: 2 }]);
  });
});

describe('the addresses the break-glass sign-in is open to', () => {
  const ALLOWED = { auth: { break_glass: { allowed_cidrs: ['10.0.0.0/8', '2001:db8::/32', '203.0.113.7'] } }, server: { trusted_proxies: ['127.0.0.1'] } };
  const denied = (database: TestDatabase) => rows(database.ownerUrl, "SELECT actor_id, actor_role, result, detail FROM audit_events WHERE action = 'access.denied'");

  it.each(['10.1.2.3', '::ffff:10.1.2.3', '2001:db8::1', '203.0.113.7'])('admits %s', async (address) => {
    const api = await served(ALLOWED);

    expect((await api.signIn({ address })).statusCode).toBe(204);
  });

  it.each([
    ['another IPv4 address', { address: '192.0.2.1' }],
    ['another IPv6 address', { address: '2001:db9::1' }],
    ['a forwarded address an untrusted hop names', { address: '198.51.100.7', headers: { 'x-forwarded-for': '10.0.0.1' } }],
    ['no address that can be told', { address: '127.0.0.1', headers: { 'x-forwarded-for': 'unknown' } }],
  ] as const)('refuses %s on both routes, before the limit and every other check, recording no address', async (_what, from: From) => {
    const api = await served(ALLOWED);
    const person = await api.browser(from);

    for (let again = 0; again < 2; again += 1) expect(refusalOf(await person.post(LOGIN, { name: NAME, password: PASSWORD }))).toEqual([403, 'ACCESS_DENIED', undefined, undefined]);
    expect(refusalOf(await person.mfa('A'.repeat(43), 'no code'))).toEqual([403, 'ACCESS_DENIED', undefined, undefined]);
    const event = { actor_id: ANONYMOUS_ACTOR_ID, actor_role: null, result: 'denied', detail: null };
    await vi.waitFor(async () => expect(await denied(api.database)).toEqual([event, event, event]));
    expect(await api.events()).toEqual([]);
  });

  it.each([
    ['a body that does not fit', { name: 1 }],
    ['a body that cannot be parsed', '{'],
  ])('refuses an address outside it before %s is looked at', async (_what, body) => {
    const api = await served(ALLOWED);
    const person = await api.browser({ address: '192.0.2.1' });
    const inside = await api.browser({ address: '10.1.2.3' });

    for (const url of [LOGIN, MFA]) {
      expect(refusalOf(await person.send(url, body))).toEqual([403, 'ACCESS_DENIED', undefined, undefined]);
      expect((await inside.send(url, body)).statusCode).toBe(400);
    }
    await vi.waitFor(async () => expect(await denied(api.database)).toHaveLength(2));
  });

  it('refuses no address that can be told also with no list, whatever the body', async () => {
    const api = await served({ server: ALLOWED.server });
    const person = await api.browser({ address: '127.0.0.1', headers: { 'x-forwarded-for': 'unknown' } });

    expect(refusalOf(await person.send(LOGIN, {}))).toEqual([403, 'ACCESS_DENIED', undefined, undefined]);
  });

  it('records an address that came with a zone without it, signed in and refused', async () => {
    const api = await served(ALLOWED);
    const person = await api.browser({ address: '127.0.0.1', headers: { 'x-forwarded-for': '2001:db8::24%eth0' } });

    expect((await person.mfa(await person.challengeFor(NAME), 'no code')).statusCode).toBe(400);
    api.pass();
    expect((await person.mfa(await person.challengeFor(NAME), await api.code())).statusCode).toBe(204);
    await vi.waitFor(async () => expect((await api.events()).map((event) => [event['result'], event['detail']])).toEqual([['refused', { clientAddress: '2001:db8::24' }], ['success', { clientAddress: '2001:db8::24' }]]));
  });

  it('takes a range of length 0 as every address of its family', async () => {
    const api = await served({ auth: { break_glass: { allowed_cidrs: ['0.0.0.0/0'] } } });

    expect((await api.signIn({ address: '198.51.100.77' })).statusCode).toBe(204);
    const other = await api.browser({ address: '2001:db8::1' });
    expect((await other.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(403);
  });

  it.each([
    ['an empty list', 'sso', { allowed_cidrs: [] }],
    ['an entry that is no range', 'sso', { allowed_cidrs: ['10.0.0.0/33'] }],
    ['a name', 'sso', { allowed_cidrs: ['office.example.test'] }],
    ['user-based mode', 'user_based', { allowed_cidrs: ['10.0.0.0/8'] }],
    ['no mode', 'none', {}],
  ] as const)('stops the start for %s, naming the key and no value', async (_what, mode, block) => {
    const database = await installed();
    const path = join(folder, `${(files += 1)}.yaml`);
    const auth = mode === 'sso' ? authBlockOf('sso', { break_glass: block }) : { ...(mode === 'none' ? {} : USER_BASED), break_glass: block };
    writeFileSync(path, stringify({ sources: [], auth, server: { public_url: PUBLIC_ORIGIN } }));

    const started = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: path, ...SSO_SECRET_ENV, ...TOTP_ENVIRONMENT }, undefined, SIGN_IN);

    expect(started.result.exitCode).toBe(1);
    expect(started.stderr).toContain('auth.break_glass');
    expect(started.stderr).not.toContain('office.example.test');
  });
});

describe('the alert on repeated failures', () => {
  async function watched() {
    let logged = '';
    const api = await served({ logger: pino({ level: 'warn' }, { write: (line: string) => (logged += line) }) });
    const lines = () => logged.split('\n').filter((line) => line.includes('identity.break_glass_alert')).map((line) => JSON.parse(line) as Record<string, unknown>);
    const alerts = () => rows(api.database.ownerUrl, "SELECT actor_role, result, resource_type, resource_ref, detail FROM audit_events WHERE action = 'auth.break_glass.alert'");
    const fail = async (name: string) => {
      api.pass();
      const person = await api.browser();
      expect((await person.mfa(await person.challengeFor(name, 'a password that is not it'), 'no code')).statusCode).toBe(400);
    };
    return { api, lines, alerts, fail };
  }

  it('comes once at the fifth failure in a quarter of an hour, unknown names counted, and again only after it', async () => {
    const { api, lines, alerts, fail } = await watched();

    for (const name of [NAME, 'nobody.here', NAME, 'left.over']) await fail(name);
    expect(lines()).toEqual([]);
    await fail(NAME);
    for (let more = 0; more < 6; more += 1) await fail(NAME);

    expect(lines()).toMatchObject([{ event: 'identity.break_glass_alert', failures: 5, userId: api.id }]);
    expect(Object.keys(lines()[0] ?? {}).sort()).toEqual(['event', 'failures', 'hostname', 'level', 'msg', 'pid', 'time', 'userId']);
    const event = { actor_role: 'system', result: 'success', resource_type: 'user', resource_ref: api.id, detail: null };
    await vi.waitFor(async () => expect(await alerts()).toEqual([event]));

    api.pass(15 * 60_000);
    for (let again = 0; again < 4; again += 1) await fail(NAME);
    expect(lines()).toHaveLength(1);
    await fail(NAME);
    expect(lines()).toHaveLength(2);
    await vi.waitFor(async () => expect(await alerts()).toEqual([event, event]));
  });

  it('is not raised by right passwords and codes that fail only because the key of the authenticators was changed, and the log names the cause', async () => {
    let logged = '';
    const api = await served({ logger: pino({ level: 'warn' }, { write: (line: string) => (logged += line) }) });
    await rows(api.database.ownerUrl, "UPDATE local_credentials SET totp_secret = decode('01' || repeat('ab', 60), 'hex')");

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const answer = await api.signIn();
      expect([answer.statusCode, answer.json().error.details]).toEqual([400, { reason: 'sign-in-failed' }]);
    }

    expect(logged).not.toContain('identity.break_glass_alert');
    expect(logged.match(/identity\.authenticator_key_mismatch/g)).toHaveLength(6);
    expect(logged).toContain(api.id);
    expect(await rows(api.database.ownerUrl, 'SELECT failed_attempts, locked_until FROM local_credentials')).toEqual([{ failed_attempts: 0, locked_until: null }]);
    expect((await api.events()).map(({ actor_id, result }) => [actor_id, result])).toEqual(Array.from({ length: 6 }, () => [api.id, 'refused']));
    expect(await rows(api.database.ownerUrl, "SELECT 1 FROM audit_events WHERE action = 'auth.break_glass.alert'")).toEqual([]);
  });

  it('names no account where none was made', async () => {
    let logged = '';
    const database = await installed();
    const logger = pino({ level: 'warn' }, { write: (line: string) => (logged += line) });
    let clock = 0;
    const createThrottle: typeof createMemorySignInThrottle = (limits, report) => createMemorySignInThrottle(limits, report, () => clock);
    const build = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension({ createThrottle }) } };
    const { result } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile('sso'), ...SSO_SECRET_ENV, ...TOTP_ENVIRONMENT }, undefined, { ...build, logger });
    if (result.exitCode !== 0) throw new Error('the server did not start');
    stops.push(() => stopApi(result));
    const person = await browserOf(result.app);

    for (let failure = 0; failure < 5; failure += 1, clock += 10_001) expect((await person.mfa(await person.challengeFor('nobody.here'), 'no code')).statusCode).toBe(400);

    const line = logged.split('\n').find((text) => text.includes('identity.break_glass_alert'));
    expect(Object.keys(JSON.parse(line ?? '{}') as object).sort()).toEqual(['event', 'failures', 'hostname', 'level', 'msg', 'pid', 'time']);
    const stored = () => rows(database.ownerUrl, "SELECT resource_type, resource_ref FROM audit_events WHERE action = 'auth.break_glass.alert'");
    await vi.waitFor(async () => expect(await stored()).toEqual([{ resource_type: null, resource_ref: null }]));
  });

  it('counts the failed password changes of the account', async () => {
    const { api, lines, fail } = await watched();
    const cookie = sessionIn((await api.signIn()).headers['set-cookie']);
    const me = await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie } });
    const headers = { host: HOST, origin: PUBLIC_ORIGIN, cookie, 'x-neburyx-proof': String(me.headers['x-neburyx-proof']) };
    for (let failure = 0; failure < 4; failure += 1) await fail(NAME);

    api.pass();
    const changed = await api.app.inject({ method: 'POST', url: '/v1/me/password', headers, payload: { currentPassword: 'a password that is not it', code: '000000', newPassword: 'another synthetic phrase of some length' } });

    expect(changed.statusCode).toBe(400);
    expect(lines()).toHaveLength(1);
  });
});

describe('replacing the factors of the account', () => {
  const NEW_PASSWORD = 'another synthetic phrase of some length';
  const replace = (database: TestDatabase, script: Script = {}) => breakGlass(database, ['create', '--replace'], { script: { passwords: [NEW_PASSWORD, NEW_PASSWORD], ...script } });
  const held = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT password_hash, totp_secret, credential_version FROM local_credentials');
  const replaced = (database: TestDatabase) => rows(database.ownerUrl, "SELECT actor_role, resource_ref FROM audit_events WHERE action = 'user.break_glass.replace'");

  it('says on stdout, as its last line, that the password and authenticator are new and the sessions ended, and nothing on stderr', async () => {
    const database = await installed();
    expect((await breakGlass(database)).code).toBe(0);

    const run = await replace(database);

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(printedLines(run.stdout)).toEqual([`The break-glass account ${NAME} has a new password and authenticator. Its sessions are ended.`, '']);
  });

  it('keeps the account and its name, and leaves the old password, code, session and challenge dead', async () => {
    const api = await served();
    const cookie = sessionIn((await api.signIn()).headers['set-cookie']);
    api.pass();
    const waiting = await api.browser();
    const challenge = await waiting.challengeFor(NAME);

    const run = await replace(api.database);

    expect([run.code, run.stderr, run.asked]).toEqual([0, '', ['Password: ', 'Password again: ', 'Code from the app: ']]);
    expect(await replaced(api.database)).toEqual([{ actor_role: 'system', resource_ref: api.id }]);
    expect(await rows(api.database.ownerUrl, 'SELECT id, login_name FROM users WHERE break_glass')).toEqual([{ id: api.id, login_name: NAME }]);
    expect(await held(api.database)).toMatchObject([{ credential_version: 2 }]);
    expect((await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie } })).statusCode).toBe(401);
    expect((await waiting.mfa(challenge, await api.code())).statusCode).toBe(400);
    expect((await api.signIn()).statusCode).toBe(400);
    api.pass();
    const person = await api.browser();
    const oldCode = await person.mfa(await person.challengeFor(NAME, NEW_PASSWORD), await api.code());
    expect(oldCode.statusCode).toBe(400);
    api.pass();
    await rows(api.database.ownerUrl, 'UPDATE local_credentials SET totp_last_step = NULL');
    const again = await api.browser();
    expect((await again.mfa(await again.challengeFor(NAME, NEW_PASSWORD), totpCode(keyOf(run.stdout), totpStepAt(new Date())))).statusCode).toBe(204);
  });

  it('is refused where there is no account, and changes nothing when unconfirmed or unrecorded', async () => {
    const database = await installed();
    const none = await replace(database);
    expect([none.code, none.stderr, none.asked]).toEqual([1, 'there is no break-glass account\n', []]);

    expect((await breakGlass(database)).code).toBe(0);
    const before = await held(database);
    expect((await replace(database, { codes: ['no code', 'no code', 'no code'] })).code).toBe(1);
    expect(await held(database)).toEqual(before);
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);
    expect((await replace(database)).code).toBe(1);
    expect(await held(database)).toEqual(before);
  });

  it('gives the account factors again where its row of them was lost, which a start and an unlock refuse', async () => {
    const database = await installed();
    expect((await breakGlass(database)).code).toBe(0);
    await rows(database.ownerUrl, 'DELETE FROM local_credentials');
    const sentence = 'the break-glass account has no password and authenticator: run neburyx admin break-glass create --replace';

    const unlocked = await breakGlass(database, ['unlock'], { terminal: false });
    expect([unlocked.code, unlocked.stderr]).toEqual([1, `${sentence}\n`]);
    const started = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile('sso'), ...SSO_SECRET_ENV, ...TOTP_ENVIRONMENT }, undefined, SIGN_IN);
    expect([started.result.exitCode, started.stderr]).toEqual([1, `invalid configuration: ${sentence}\n`]);

    expect((await replace(database)).code).toBe(0);
    expect(await held(database)).toHaveLength(1);
  });

  it('refuses a challenge made before the row of factors was lost and made anew', async () => {
    const api = await served();
    const person = await api.browser();
    const challenge = await person.challengeFor(NAME);
    await rows(api.database.ownerUrl, 'DELETE FROM local_credentials');

    const run = await replace(api.database, { passwords: [PASSWORD, PASSWORD] });

    expect(run.code).toBe(0);
    await rows(api.database.ownerUrl, 'UPDATE local_credentials SET totp_last_step = NULL');
    expect((await person.mfa(challenge, totpCode(keyOf(run.stdout), totpStepAt(new Date())))).statusCode).toBe(400);
  });

  it('leaves the new authenticator unused by a sign-in whose code was checked before its factors were made anew', async () => {
    const api = await served();
    const person = await api.browser();
    const challenge = await person.challengeFor(NAME);
    const code = await api.code();
    const holder = testPool(api.database.ownerUrl);
    const client = await holder.connect();
    stops.unshift(async () => {
      client.release();
      await holder.end();
    });
    // a repair that repeats the version, committing while the sign-in waits to record the step of its code
    await client.query('BEGIN');
    await client.query("UPDATE local_credentials SET password_hash = password_hash || 'x', totp_last_step = 1");
    const signing = person.mfa(challenge, code).then((answer) => answer);
    await vi.waitFor(async () => expect(await rows(api.database.ownerUrl, 'SELECT 1 FROM pg_locks WHERE NOT granted')).toHaveLength(1), { timeout: 10_000 });
    await client.query('COMMIT');

    expect((await signing).statusCode).toBe(400);
    expect(await rows(api.database.ownerUrl, 'SELECT totp_last_step FROM local_credentials')).toEqual([{ totp_last_step: '1' }]);
  });

  it('leaves one password and authenticator that go together after two replacements at once', async () => {
    const api = await served();
    const passwords = [NEW_PASSWORD, `${NEW_PASSWORD} again`];

    const runs = await Promise.all(passwords.map((password) => replace(api.database, { passwords: [password, password] })));

    expect(runs.map((run) => run.code)).toEqual([0, 0]);
    expect(await held(api.database)).toMatchObject([{ credential_version: 3 }]);
    expect(await replaced(api.database)).toHaveLength(2);
    const signedIn = [];
    for (const [index, run] of runs.entries()) {
      for (const password of passwords) {
        api.pass();
        // a right code is used up whatever the password, so each try is given its step back
        await rows(api.database.ownerUrl, 'UPDATE local_credentials SET totp_last_step = NULL');
        const person = await api.browser();
        const answer = await person.mfa(await person.challengeFor(NAME, password), totpCode(keyOf(run.stdout), totpStepAt(new Date())));
        if (answer.statusCode === 204) signedIn.push([index, passwords.indexOf(password)]);
      }
    }
    expect(signedIn).toEqual([[signedIn[0]?.[0], signedIn[0]?.[0]]]);
  });

  it('takes the code that confirmed it as used, and accepts a later one', async () => {
    const api = await served();

    const run = await replace(api.database);

    const [kept] = await rows(api.database.ownerUrl, 'SELECT totp_last_step FROM local_credentials');
    const step = Number(kept?.['totp_last_step']);
    expect(totpCode(keyOf(run.stdout), step)).toBe(run.typedCodes[0]);
    const signIn = async (code: string) => {
      api.pass();
      const person = await api.browser();
      return (await person.mfa(await person.challengeFor(NAME, NEW_PASSWORD), code)).statusCode;
    };
    expect([await signIn(run.typedCodes[0] ?? ''), await signIn(totpCode(keyOf(run.stdout), step + 1))]).toEqual([400, 204]);
  });

  it('leaves the sessions and a sign-in in progress usable when it cannot be recorded', async () => {
    const api = await served();
    const cookie = sessionIn((await api.signIn()).headers['set-cookie']);
    api.pass();
    const waiting = await api.browser();
    const challenge = await waiting.challengeFor(NAME);
    const before = await held(api.database);
    await rows(api.database.ownerUrl, "ALTER TABLE audit_events ADD CONSTRAINT no_replacement CHECK (action <> 'user.break_glass.replace')");

    expect((await replace(api.database)).code).toBe(1);

    expect(await held(api.database)).toEqual(before);
    expect((await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie } })).statusCode).toBe(200);
    expect((await waiting.mfa(challenge, await api.code())).statusCode).toBe(204);
  });

  it('gives no session to a sign-in that issues one while it commits', async () => {
    const api = await served();
    const person = await api.browser();
    const challenge = await person.challengeFor(NAME);
    const code = await api.code();
    const holder = testPool(api.database.ownerUrl);
    const client = await holder.connect();
    stops.unshift(async () => {
      client.release();
      await holder.end();
    });
    // the replacement and the sign-in both wait on the person's row; the replacement asked first
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM users WHERE break_glass FOR UPDATE');
    const waiters = async () => (await rows(api.database.ownerUrl, 'SELECT 1 FROM pg_locks WHERE NOT granted')).length;
    const replacing = replace(api.database);
    await vi.waitFor(async () => expect(await waiters()).toBe(1), { timeout: 10_000 });
    const signing = person.mfa(challenge, code).then((answer) => answer);
    await vi.waitFor(async () => expect(await waiters()).toBe(2), { timeout: 10_000 });
    await client.query('COMMIT');

    expect((await replacing).code).toBe(0);
    expect((await signing).statusCode).toBe(400);
    expect(await rows(api.database.ownerUrl, 'SELECT 1 FROM sessions')).toEqual([]);
  });
});

describe('unlocking the account', () => {
  const unlocks = (database: TestDatabase) => rows(database.ownerUrl, "SELECT actor_role, resource_ref FROM audit_events WHERE action = 'user.break_glass.unlock'");
  const unlock = (database: TestDatabase) => breakGlass(database, ['unlock'], { terminal: false });

  it('admits the next attempt of a slowed address while the server runs, and counts the failures again from none', async () => {
    let logged = '';
    const api = await served({ logger: pino({ level: 'warn' }, { write: (line: string) => (logged += line) }) });
    const alerts = () => logged.split('\n').filter((line) => line.includes('identity.break_glass_alert')).length;
    const person = await api.browser();
    const fail = async () => expect((await person.mfa(await person.challengeFor(NAME, 'a password that is not it'), 'no code')).statusCode).toBe(400);
    for (let failure = 0; failure < 4; failure += 1) {
      await fail();
      api.pass();
    }
    await fail();
    expect(alerts()).toBe(1);
    expect((await person.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(429);

    const run = await unlock(api.database);

    expect([run.code, run.stderr, run.stdout]).toEqual([0, '', 'The sign-in limits of the break-glass account are cleared.\n']);
    expect(await unlocks(api.database)).toEqual([{ actor_role: 'system', resource_ref: api.id }]);
    for (let failure = 0; failure < 4; failure += 1) {
      await fail();
      api.pass();
    }
    expect(alerts()).toBe(1);
    await fail();
    expect(alerts()).toBe(2);
  });

  it('leaves the limit when its event cannot be stored', async () => {
    const api = await served();
    const person = await api.browser();
    await person.challengeFor(NAME);
    await rows(api.database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${api.database.appRole}`);

    expect((await unlock(api.database)).code).toBe(1);

    expect((await person.post(LOGIN, { name: NAME, password: PASSWORD })).statusCode).toBe(429);
    expect(await rows(api.database.ownerUrl, 'SELECT throttle_cleared_at FROM local_credentials')).toEqual([{ throttle_cleared_at: null }]);
  });

  it.each([
    ['there is no account', 'sso', 'there is no break-glass account\n'],
    ['sign-in is user-based', 'user_based', 'the break-glass account is for single sign-on: set auth.mode to sso\n'],
  ] as const)('is refused where %s', async (_what, mode, sentence) => {
    const database = await installed(mode);

    const run = await breakGlass(database, ['unlock'], { mode, terminal: false });

    expect([run.code, run.stderr]).toEqual([1, sentence]);
  });
});
