import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { localLoginResponseSchema, openedInviteSchema, type ExtensionCommandTerminal, type ProfileExtension, type OpenRunRecordRemoval } from '@neburyx/contracts';
import { createIdentityExtension } from './identity-build.js';
import { createMemorySignInThrottle, totpCode, totpStepAt, type HashingQueue, type MemorySignInThrottle } from '@neburyx/ee-auth/testing';
import { pino } from 'pino';
import { stringify } from 'yaml';
import { afterAll, afterEach, beforeAll, expect, vi } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from './database.js';
import { startPostgres } from './postgres.js';
import { startApi, stopApi } from './start-api.js';
import type { StartIo } from '../start.js';
import { SSO_SECRET_ENV } from './sign-in-mapping.js';
import { TOTP_ENVIRONMENT } from './totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
export const ORIGIN = 'http://localhost:8080';
export const HOST = 'localhost:8080';
export const SECURE_ORIGIN = 'https://nbx.example';
export const LOGIN = '/v1/auth/local/login';
export const MFA = '/v1/auth/local/mfa';
export const PASSWORD = 'a synthetic phrase of some length';
export const WRONG_PASSWORD = 'another synthetic phrase entirely';

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

export const codeAt = (key: string, step: number): string => totpCode(fromBase32(key), step);
export const codeOf = (key: string): string => codeAt(key, totpStepAt(new Date()));
export const wrongCodeOf = (key: string): string => {
  const taken = new Set([-2, -1, 0, 1, 2].map((offset) => totpCode(fromBase32(key), totpStepAt(new Date()) + offset)));
  return Array.from({ length: 10 }, (_, digit) => String(digit).repeat(6)).find((code) => !taken.has(code)) ?? '';
};

/**
 * A built application over a real Postgres for each case, and what a test does to it as a person or an operator would. Call it once at the top of a test file.
 * `forgetCodeStatement` clears the used code of the account `$1`: a test file gives it, as only tests may name the table of credentials outside the identity package.
 */
export function useSignInRig({ forgetCodeStatement }: { readonly forgetCodeStatement: string }) {
  const folder = mkdtempSync(join(tmpdir(), 'sign-in-'));
  const behindProxy = new Set<string>();
  const opened: Array<() => unknown> = [];
  let postgres: Awaited<ReturnType<typeof startPostgres>> | undefined;

  beforeAll(async () => {
    postgres = await startPostgres();
  });
  afterEach(async () => {
    vi.useRealTimers();
    // the last opened goes first, so a held lock or place is let go before what waits on it is closed
    const failures: unknown[] = [];
    for (const close of opened.splice(0).reverse()) {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw new AggregateError(failures, 'a closer failed');
  });
  afterAll(async () => {
    try {
      await postgres?.stop();
    } finally {
      rmSync(folder, { recursive: true, force: true });
      clearRegisteredExtension();
    }
  });

  function mappingFile(name: string, settings: { readonly auth?: object; readonly server?: { readonly public_url: string; readonly trusted_proxies?: readonly string[] }; readonly sources?: readonly unknown[]; readonly links?: object }): string {
    const path = join(folder, `${name}.yaml`);
    writeFileSync(path, stringify({ sources: [], ...settings }, { aliasDuplicateObjects: false }));
    if (settings.server?.public_url === SECURE_ORIGIN) behindProxy.add(path);
    return path;
  }

  async function running(file: string, { hashing, load, env: more = {}, io = {}, identity = (built) => built, beforeStart, removal }: { /** The removal of old run records, as the image registers it; absent, none runs. */ readonly removal?: () => Promise<OpenRunRecordRemoval>; readonly beforeStart?: (databaseUrl: string) => Promise<void>; readonly identity?: (built: ProfileExtension) => ProfileExtension; readonly hashing?: HashingQueue; readonly load?: () => Promise<ProfileExtension>; readonly env?: Readonly<Record<string, string>>; readonly io?: Partial<StartIo> } = {}) {
    // what the application counts attempts in, and how far the test has moved the clock of those counts
    let throttle: MemorySignInThrottle | undefined;
    let movedMs = 0;
    const createThrottle: typeof createMemorySignInThrottle = (limits, report) => (throttle = createMemorySignInThrottle(limits, report, () => performance.now() + movedMs));
    const BUILD = { extensionLoader: { load: load ?? (async () => ({ name: 'none', routeGroups: [] })), loadIdentity: async () => identity(createIdentityExtension({ createThrottle, ...(hashing === undefined ? {} : { hashing }) })), ...(removal === undefined ? {} : { loadRunRecordRemoval: removal }) } };
    if (postgres === undefined) throw new Error('the rig is used inside a test');
    const database = await postgres.newDatabase();
    const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file, ...more }, SHIPPED, BUILD);
    expect([migrated.code, migrated.stderr]).toEqual([0, '']);
    await beforeStart?.(database.appUrl);
    let logged = '';
    const logger = pino({ level: 'trace' }, { write: (line: string) => (logged += line) });
    const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV, ...more };
    const start = async () => {
      const { result, stderr } = await startApi(env, undefined, { ...BUILD, logger, ...io });
      if (result.exitCode !== 0) throw new Error(stderr);
      return result;
    };
    let server = await start();
    opened.push(() => stopApi(server));

    const secure = behindProxy.has(file);
    const origin = secure ? SECURE_ORIGIN : ORIGIN;
    const from: Record<string, string> = secure ? { host: 'nbx.example', 'x-forwarded-proto': 'https' } : { host: HOST };

    // `hop` is what the machine at the other end of the connection adds: its own address, or the one a proxy reports
    const browser = async (hop: { readonly remoteAddress?: string; readonly forwardedFor?: string } = {}) => {
      const through = { ...from, ...(hop.forwardedFor === undefined ? {} : { 'x-forwarded-for': hop.forwardedFor }) };
      const facts = await server.app.inject({ url: '/v1/auth/sign-in', headers: { ...through, 'x-neburyx-proof-request': '1' } });
      const cookie = String(facts.headers['set-cookie']).split(';')[0] ?? '';
      const headers = { ...through, origin, cookie, 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
      const post = (url: string, payload: unknown, more: Record<string, string> = {}) => server.app.inject({ method: 'POST', url, headers: { ...headers, ...more }, payload: payload as object, ...(hop.remoteAddress === undefined ? {} : { remoteAddress: hop.remoteAddress }) });
      const login = async (name: string, password = PASSWORD): Promise<string> => {
        const response = await post(LOGIN, { name, password });
        expect(response.statusCode, response.body).toBe(200);
        return localLoginResponseSchema.parse(response.json()).challenge;
      };
      return { headers, post, login, mfa: (challenge: string, code: string) => post(MFA, { challenge, code }) };
    };

    const sql = (text: string, values: readonly unknown[] = []) => rows(database.ownerUrl, text, values);

    const run = async (words: readonly string[], overrides: Readonly<Record<string, string | undefined>>) => {
      let stdout = '';
      let stderr = '';
      const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
      const code = await runExtensionCommand(words, { ...env, ...overrides }, io, BUILD.extensionLoader);
      return { code, stdout, stderr };
    };
    const commandWith = (overrides: Readonly<Record<string, string | undefined>>, ...args: readonly string[]) => run(['admin', ...args], overrides);
    const command = (...args: readonly string[]) => commandWith({}, ...args);
    /** A host command that is not one of the account commands, such as `grant`. */
    const hostCommand = (...words: readonly string[]) => run(words, {});
    const commandAsking = async (terminalFor: (printed: () => string) => ExtensionCommandTerminal, ...args: readonly string[]) => {
      let stdout = '';
      let stderr = '';
      const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
      const code = await runExtensionCommand(['admin', ...args], env, io, BUILD.extensionLoader, { terminal: terminalFor(() => stdout) });
      return { code, stdout, stderr };
    };

    // made the way a person gets one: the command on the host, then the invite link
    const account = async (name: string, role = 'investigator') => {
      const invited = await command('invite', '--role', role, name);
      const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(invited.stdout)?.[1];
      if (invited.code !== 0 || token === undefined) throw new Error(invited.stderr);
      const person = await browser();
      const redeem = '/v1/auth/local/links/redeem';
      const opened = openedInviteSchema.parse((await person.post(redeem, { token })).json());
      const { key } = opened.authenticator;
      const code = codeOf(key);
      const finished = await person.post(redeem, { token, password: PASSWORD, code, ticket: opened.ticket });
      expect(finished.statusCode, finished.body).toBe(204);
      const [user] = await sql("SELECT id FROM users WHERE login_name = $1 AND status = 'active'", [name.toLowerCase()]);
      const id = String(user?.['id']);
      // the code that finished the invite is used up; the tests sign in within the same half minute
      const forgetCode = () => sql(forgetCodeStatement, [id]);
      await forgetCode();
      return { id, key, forgetCode, token, ticket: opened.ticket, redeemed: { code, cookie: person.headers.cookie, proof: person.headers['x-neburyx-proof'] } };
    };

    const sessions = () => sql('SELECT user_id FROM sessions');
    const events = () => sql(`SELECT actor_id, actor_role, action, result FROM audit_events WHERE action = 'auth.signin' ORDER BY result, actor_id`);
    /** Stops the application and starts it again, on another mapping file when one is named. */
    const restart = async (other?: string) => {
      await stopApi(server);
      if (other !== undefined) env.NEBURYX_CONFIG = other;
      server = await start();
    };

    /** A second application over the same database and settings file, left running beside the first until the test ends. */
    const beside = async (more: Readonly<Record<string, string>> = {}) => {
      const { result, stderr } = await startApi({ ...env, ...more }, undefined, { ...BUILD, logger, ...io });
      if (result.exitCode !== 0) throw new Error(stderr);
      opened.push(() => stopApi(result));
      return result.app;
    };

    // runs `first` then `second` while the person's row is held, so both wait for it in that order
    const inLine = async <First, Second>(userId: string, first: () => Promise<First>, second: () => Promise<Second>): Promise<readonly [First, Second]> => {
      const holder = testPool(database.ownerUrl);
      opened.push(() => holder.end());
      const held = await holder.connect();
      const waiting = (count: number) =>
        vi.waitFor(async () => expect(await rows(database.adminUrl, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).toHaveLength(count), { timeout: 10_000 });
      try {
        await held.query('BEGIN');
        await held.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
        const earlier = first();
        await waiting(1);
        const later = second();
        await waiting(2);
        await held.query('COMMIT');
        return [await earlier, await later];
      } finally {
        held.release(true);
      }
    };

    /** Starts the application over the same database with another mapping file, and gives what that start says; one that did start is stopped. */
    const startWith = async (other: string, more: Readonly<Record<string, string>> = {}) => {
      const { result, stderr } = await startApi({ ...env, ...more, NEBURYX_CONFIG: other }, undefined, { ...BUILD, logger, ...io });
      if (result.exitCode === 0) await stopApi(result);
      return { exitCode: result.exitCode, stderr };
    };

    const counted = () => (throttle?.contents() ?? []).map((store) => store.size);
    const later = (ms: number) => void (movedMs += ms);

    return { database, account, command, commandWith, hostCommand, commandAsking, inLine, browser, sql, sessions, events, restart, beside, startWith, counted, later, logged: () => logged, app: () => server.app };
  }

  return { mappingFile, running, opened };
}
