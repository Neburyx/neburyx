import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANONYMOUS_ACTOR_ID, errorResponseSchema } from '@neburyx/contracts';
import { createIdentityExtension } from '../testing/identity-build.js';
import { createSessionStore, parseSessionSettings } from '@neburyx/ee-auth/testing';
import { stringify } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { codeOf, HOST, openInviteLink, PUBLIC_ORIGIN, signInBrowser } from '../testing/sign-in-browser.js';
import { SSO_SECRET_ENV, authBlockOf } from '../testing/sign-in-mapping.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const folder = mkdtempSync(join(tmpdir(), 'account-refusal-'));

let postgres: TestPostgres;
const opened: Array<() => unknown> = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterEach(async () => {
  // the last opened goes first, so what holds a lock is let go before what waits on it is closed
  for (const close of opened.splice(0).reverse()) await close();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

async function running(mode: 'user_based' | 'sso' = 'user_based') {
  const file = join(folder, `${mode}.yaml`);
  writeFileSync(file, stringify({ auth: mode === 'sso' ? authBlockOf('sso') : USER_BASED, server: { public_url: PUBLIC_ORIGIN }, sources: [] }));
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file }, SHIPPED, BUILD);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV };
  const { result, stderr } = await startApi(env, undefined, BUILD);
  if (result.exitCode !== 0) throw new Error(stderr);
  opened.push(() => stopApi(result));
  const { app } = result;
  const sql = (text: string, values: readonly unknown[] = []) => rows(database.ownerUrl, text, values);

  const admin = async (...args: readonly string[]) => {
    let out = '';
    const io = { stdout: { write: (text: string) => (out += text) }, stderr: { write: (text: string) => (out += text) } };
    return { code: await runExtensionCommand(['admin', ...args], env, io, BUILD.extensionLoader), out };
  };
  const command = async (verb: 'disable' | 'enable', ...selector: readonly string[]) => expect(await admin(verb, ...selector)).toMatchObject({ code: 0 });

  /** An account made the way a person gets one, with its code unused. */
  const person = async (name: string) => {
    const invited = await admin('invite', '--role', 'investigator', name);
    const link = await openInviteLink(app, /#t=([A-Za-z0-9_-]{43})$/m.exec(invited.out)?.[1] ?? '');
    expect((await link.finish()).statusCode).toBe(204);
    const [user] = await sql('SELECT id FROM users WHERE login_name = $1', [name]);
    const id = String(user?.['id']);
    // the code that finished the invite is used up; the tests sign in within the same half minute
    await sql('UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1', [id]);
    return { id, key: link.key };
  };

  const me = (cookie: string) => app.inject({ url: '/v1/me', headers: { host: HOST, cookie } });
  const sessions = () => sql('SELECT revoked_at IS NOT NULL AS revoked FROM sessions');
  return { app, database, sql, command, person, me, sessions };
}

const cookieOf = (response: { headers: Record<string, unknown> }): string => String([response.headers['set-cookie']].flat()[0]).split(';')[0] ?? '';

/** What a refused answer says, without what differs from one request to the next. */
function shapeOf({ statusCode, headers, json }: { statusCode: number; headers: Record<string, unknown>; json: () => unknown }): unknown {
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !['date', 'x-trace-id'].includes(name)));
  const { traceId: _, ...error } = errorResponseSchema.parse(json()).error;
  return { statusCode, headers: kept, error };
}

const signInFailed = { statusCode: 400, error: { code: 'INVALID_REQUEST', details: { reason: 'sign-in-failed' } } };

describe('the session of an account disabled by the command', () => {
  it('is refused from then on where the person signed in with a password and a code', async () => {
    const api = await running();
    const sam = await api.person('sam');
    const browser = await signInBrowser(api.app);
    const cookie = cookieOf(await browser.mfa(await browser.challengeFor('sam'), codeOf(sam.key)));
    expect((await api.me(cookie)).statusCode).toBe(200);

    await api.command('disable', 'sam');

    const refused = await api.me(cookie);
    expect([refused.statusCode, errorResponseSchema.parse(refused.json()).error.code]).toEqual([401, 'UNAUTHENTICATED']);
  });

  it('is refused from then on in SSO mode', async () => {
    const api = await running('sso');
    const id = randomUUID();
    await api.sql(`INSERT INTO users (id, issuer, subject, email, display_name, role) VALUES ($1, 'https://idp.example.test', $2, 'sam@example.test', 'Sample Person', 'investigator')`, [id, id]);
    const limits = parseSessionSettings(undefined);
    if (!limits.ok) throw new Error('the default limits are refused');
    const pool = testPool(api.database.appUrl);
    opened.push(() => pool.end());
    const token = await createSessionStore({ pool, limits: limits.limits }).issue(id);
    const cookie = `nbx_session=${String(token)}`;
    expect((await api.me(cookie)).statusCode).toBe(200);

    await api.command('disable', '--email', 'sam@example.test');

    const refused = await api.me(cookie);
    expect([refused.statusCode, errorResponseSchema.parse(refused.json()).error.code]).toEqual([401, 'UNAUTHENTICATED']);
  });
});

describe('a sign-in to an account disabled by the command', () => {
  it('is answered at both steps as for a name nobody has, and starts nothing', async () => {
    const api = await running();
    const sam = await api.person('sam');
    await api.person('kim');
    await api.command('disable', 'sam');
    const browser = await signInBrowser(api.app);

    const answers = await Promise.all(([['sam', undefined], ['nobody', undefined], ['kim', 'another synthetic phrase entirely']] as const).map(async ([name, password]) => {
      const first = await browser.login(name, password);
      const { challenge } = first.json() as { challenge: string };
      const second = await browser.mfa(challenge, codeOf(sam.key));
      return { first: [first.statusCode, first.headers['content-length'], first.headers['set-cookie']], second: shapeOf(second), cookie: second.headers['set-cookie'] };
    }));

    const [disabled, unknown, wrong] = answers;
    expect(disabled?.first).toEqual(unknown?.first);
    expect(disabled?.first).toEqual(wrong?.first);
    expect(disabled?.second).toMatchObject(signInFailed);
    expect(disabled?.second).toEqual(unknown?.second);
    expect(disabled?.second).toEqual(wrong?.second);
    expect(answers.map(({ cookie }) => cookie)).toEqual([undefined, undefined, undefined]);
    expect(await api.sessions()).toEqual([]);
    // a disabled account is not an active one, so the refusal names nobody
    await vi.waitFor(async () => expect(await api.sql(`SELECT 1 FROM audit_events WHERE action = 'auth.signin' AND actor_id = $1 AND result = 'refused'`, [ANONYMOUS_ACTOR_ID])).toHaveLength(2));
    expect(await api.sql(`SELECT 1 FROM audit_events WHERE action = 'auth.signin' AND actor_id = $1`, [sam.id])).toEqual([]);
  });

  it('stays refused for a password step taken before a disable and an enable', async () => {
    const api = await running();
    const sam = await api.person('sam');
    const browser = await signInBrowser(api.app);
    const challenge = await browser.challengeFor('sam');

    await api.command('disable', 'sam');
    await api.command('enable', 'sam');
    const answer = await browser.mfa(challenge, codeOf(sam.key));

    expect(shapeOf(answer)).toMatchObject(signInFailed);
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect(await api.sessions()).toEqual([]);
    // the same code with a new password step signs in, so it was the old step that was refused
    expect((await browser.mfa(await browser.challengeFor('sam'), codeOf(sam.key))).statusCode).toBe(204);
  });
});

describe('the last sign-in step and a disable at once', () => {
  /** Holds the person's row while the two line up on it in the order given, then lets them run. */
  async function inLine<First, Second>(api: Awaited<ReturnType<typeof running>>, id: string, first: () => Promise<First>, second: () => Promise<Second>): Promise<readonly [First, Second]> {
    const holder = testPool(api.database.adminUrl);
    const held = await holder.connect();
    const waiting = (count: number) =>
      vi.waitFor(async () => expect(await rows(api.database.adminUrl, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).toHaveLength(count), { timeout: 10_000 });
    try {
      await held.query('BEGIN');
      await held.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);
      const earlier = first();
      await waiting(1);
      const later = second();
      await waiting(2);
      await held.query('COMMIT');
      return [await earlier, await later];
    } finally {
      held.release(true);
      await holder.end();
    }
  }

  async function atTheLastStep() {
    const api = await running();
    const sam = await api.person('sam');
    const browser = await signInBrowser(api.app);
    const challenge = await browser.challengeFor('sam');
    const signIn = () => browser.mfa(challenge, codeOf(sam.key));
    const disable = () => api.command('disable', 'sam');
    return { api, sam, signIn, disable };
  }

  it('makes the session and then revokes it when the sign-in is first', async () => {
    const { api, sam, signIn, disable } = await atTheLastStep();

    const [answer] = await inLine(api, sam.id, signIn, disable);

    expect(answer.statusCode).toBe(204);
    expect(await api.sessions()).toEqual([{ revoked: true }]);
    expect((await api.me(cookieOf(answer))).statusCode).toBe(401);
  });

  it('makes no session when the disable is first', async () => {
    const { api, sam, signIn, disable } = await atTheLastStep();

    const [, answer] = await inLine(api, sam.id, disable, signIn);

    expect(shapeOf(answer)).toMatchObject(signInFailed);
    expect(answer.headers['set-cookie']).toBeUndefined();
    expect(await api.sessions()).toEqual([]);
  });
});
