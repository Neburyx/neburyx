import { randomBytes } from 'node:crypto';
import { openedInviteSchema, openedLinkSchema, readyResponseSchema } from '@neburyx/contracts';
import { totpStepAt } from '@neburyx/ee-auth/testing';
import { describe, expect, it, vi } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { rows, testPool } from '../../../services/api/src/testing/database.js';
import { useInstallations, type Installation, type Mode, type Session } from '../../../services/api/src/testing/installation.js';
import type { TestDatabase } from '../../../services/api/src/testing/postgres.js';
import { codeAt, codeOf, LOGIN, PASSWORD, WRONG_PASSWORD, wrongCodeOf } from '../../../services/api/src/testing/sign-in-rig.js';
import { refuseEvents } from './refusing.js';
import { eventProblems, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const REDEEM = '/v1/auth/local/links/redeem';
const VERIFY = '/v1/auth/links/verify';
const LINK_SECRET = 'NEBURYX_TEST_LINK_SECRET';
const RECOVERED = 'a recovered synthetic phrase of length';
// long enough for a queued event to wait out a held writer without being given up
const INSTALL = { links: { secret_env: LINK_SECRET }, env: { [LINK_SECRET]: randomBytes(32).toString('base64'), NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000' } };

type Answer = Awaited<ReturnType<Installation['call']>>;
type Request = () => Promise<Answer>;

interface Call {
  readonly what: string;
  readonly mode?: Mode;
  /** The installation is configured for the break-glass account beside single sign-on. */
  readonly breakGlass?: boolean;
  /** Makes what the call needs, and gives the call itself, whose events are the ones counted. */
  readonly arrange: (app: Installation) => Promise<Request>;
  readonly status: number;
  readonly events: readonly Expected[];
}

const privileged = (action: string): Expected => ({ action, result: 'success', path: 'privileged' });
const queued = (action: string, result: Expected['result'] = 'success'): Expected => ({ action, result, path: 'queued' });
const DENIED = queued('access.denied', 'denied');

const tokenIn = (printed: string): string => {
  const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(printed)?.[1];
  if (token === undefined) throw new Error(`no link was printed: ${printed}`);
  return token;
};

const cookieOf = (answer: Answer, name: string): string => {
  const line = [answer.headers['set-cookie']]
    .flat()
    .filter((value): value is string => typeof value === 'string')
    .find((value) => value.startsWith(`${name}=`) || value.startsWith(`__Host-${name}=`));
  return line?.split(';', 1)[0] ?? '';
};

/** A person signed in with a local account whose authenticator key the test keeps. */
async function signedInWithKey(app: Installation) {
  const account = await app.account('ada.example');
  const person = await app.browser();
  const answer = await person.mfa(await person.login('ada.example'), codeOf(account.key));
  expect(answer.statusCode, answer.body).toBe(204);
  const cookie = cookieOf(answer, 'nbx_session');
  const me = await app.call({ userId: account.id, cookie, proof: '' }, { method: 'GET', url: '/v1/me' });
  await account.forgetCode();
  return { account, session: { userId: account.id, cookie, proof: String(me.headers['x-neburyx-proof']) } satisfies Session };
}

/** A call with no session or proof, which a route that needs one refuses. */
const unsigned = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object): Call => ({
  what: 'with no session',
  arrange: async (app) => () => app.call(undefined, { method, url, ...(payload === undefined ? {} : { payload }) }),
  status: 401,
  events: [DENIED],
});

const asked = (url: string): Call => ({ what: 'asked', arrange: async (app) => () => app.call(undefined, { method: 'GET', url }), status: 200, events: [] });

const signedCall = (method: 'GET' | 'PUT', url: string, payload?: object): Call => ({
  what: 'of a signed-in person',
  arrange: async (app) => {
    const session = await app.signIn(app.people.first);
    return () => app.call(session, { method, url, ...(payload === undefined ? {} : { payload }) });
  },
  status: 200,
  events: [],
});

const mfaCall = (what: string, event: Expected, breakGlass: boolean, right: boolean): Call => ({
  what,
  // the break-glass account exists only beside single sign-on
  ...(breakGlass ? { mode: 'sso' as const, breakGlass } : {}),
  arrange: async (app) => {
    const person = await app.browser();
    if (breakGlass) {
      const made = await app.makeBreakGlass('glass.example');
      const challenge = await person.login(made.login, made.password);
      return () => person.mfa(challenge, right ? codeAt(made.key, totpStepAt(new Date()) + 1) : wrongCodeOf(made.key));
    }
    const account = await app.account('ada.example');
    const challenge = await person.login('ada.example');
    return () => person.mfa(challenge, right ? codeOf(account.key) : wrongCodeOf(account.key));
  },
  status: right ? 204 : 400,
  events: [event],
});

const recovery = (reset: 'password' | 'authenticator'): Call => ({
  what: `a recovery link for the ${reset}`,
  arrange: async (app) => {
    const account = await app.account('ada.example');
    const token = tokenIn((await app.command('recovery-link', '--reset', reset, 'ada.example')).stdout);
    const person = await app.browser();
    if (reset === 'password') return () => person.post(REDEEM, { token, password: RECOVERED, code: codeOf(account.key) });
    const opened = openedLinkSchema.parse((await person.post(REDEEM, { token })).json());
    if (opened.purpose !== 'mfa_reset') throw new Error('the link does not open the reset of the authenticator');
    return () => person.post(REDEEM, { token, currentPassword: PASSWORD, code: codeOf(opened.authenticator.key), ticket: opened.ticket });
  },
  status: 204,
  events: [privileged(reset === 'password' ? 'user.password_reset.redeem' : 'user.authenticator_reset.redeem')],
});

const passwordChange = (what: string, currentPassword: string, status: number, events: readonly Expected[]): Call => ({
  what,
  arrange: async (app) => {
    const { account, session } = await signedInWithKey(app);
    return () => app.call(session, { method: 'POST', url: '/v1/me/password', payload: { currentPassword, code: codeOf(account.key), newPassword: RECOVERED } });
  },
  status,
  events,
});

const CALLS: Readonly<Record<string, { readonly success: readonly Call[]; readonly refusal?: readonly Call[] }>> = {
  'GET /healthz': { success: [asked('/healthz')] },
  'GET /readyz': { success: [asked('/readyz')] },
  'GET /v1/auth/sign-in': { success: [asked('/v1/auth/sign-in')] },
  'POST /v1/auth/local/login': {
    success: [
      {
        what: 'of a name and its password',
        arrange: async (app) => {
          await app.account('ada.example');
          const person = await app.browser();
          return () => person.post(LOGIN, { name: 'ada.example', password: PASSWORD });
        },
        status: 200,
        events: [],
      },
    ],
    refusal: [{ what: 'with no proof', arrange: async (app) => () => app.call(undefined, { method: 'POST', url: LOGIN, payload: { name: 'ada.example', password: PASSWORD } }), status: 403, events: [DENIED] }],
  },
  'POST /v1/auth/local/mfa': {
    success: [mfaCall('of an account', privileged('auth.signin'), false, true), mfaCall('of the break-glass account', privileged('auth.break_glass.signin'), true, true)],
    refusal: [mfaCall('with a wrong code', queued('auth.signin', 'refused'), false, false), mfaCall('of the break-glass account with a wrong code', queued('auth.break_glass.signin', 'refused'), true, false)],
  },
  'POST /v1/auth/local/links/redeem': {
    success: [
      {
        what: 'an invite',
        arrange: async (app) => {
          const token = tokenIn((await app.command('invite', '--role', 'investigator', 'cara.example')).stdout);
          const person = await app.browser();
          const opened = openedInviteSchema.parse((await person.post(REDEEM, { token })).json());
          return () => person.post(REDEEM, { token, password: PASSWORD, code: codeOf(opened.authenticator.key), ticket: opened.ticket });
        },
        status: 204,
        events: [privileged('user.invite.redeem')],
      },
      recovery('password'),
      recovery('authenticator'),
    ],
    refusal: [
      {
        what: 'a link that does not work',
        arrange: async (app) => {
          const person = await app.browser();
          return () => person.post(REDEEM, { token: 'A'.repeat(43) });
        },
        status: 404,
        events: [],
      },
    ],
  },
  'POST /v1/auth/links/verify': {
    success: [
      {
        what: 'a link with no signature',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'POST', url: VERIFY, payload: {} });
        },
        status: 200,
        events: [queued('link.verify')],
      },
    ],
    refusal: [
      {
        what: 'a signature that is not valid',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'POST', url: VERIFY, payload: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1', expires: '1', signature: 'A'.repeat(43) } });
        },
        status: 200,
        events: [queued('link.verify', 'refused')],
      },
    ],
  },
  'POST /v1/auth/oidc/login': {
    success: [
      {
        what: 'from the sign-in page',
        mode: 'sso',
        arrange: async (app) => {
          const person = await app.browser();
          return () => person.post('/v1/auth/oidc/login', {});
        },
        status: 200,
        events: [],
      },
    ],
    refusal: [{ what: 'with no proof', mode: 'sso', arrange: async (app) => () => app.call(undefined, { method: 'POST', url: '/v1/auth/oidc/login', payload: {} }), status: 403, events: [DENIED] }],
  },
  'GET /v1/auth/oidc/callback': {
    success: [
      {
        what: 'a first sign-in',
        mode: 'sso',
        arrange: async (app) => (await app.returnedFromProvider(app.people.first)).present,
        status: 303,
        // a new person's role is given by the groups, so the first sign-in records it beside the teams
        events: [privileged('auth.signin'), privileged('user.role.changed'), queued('team.membership.changed')],
      },
      {
        what: 'a sign-in that gives another role',
        mode: 'sso',
        arrange: async (app) => {
          await app.signIn(app.people.first);
          await app.sql(`UPDATE users SET role = 'viewer' WHERE subject = $1`, [app.people.first]);
          return (await app.returnedFromProvider(app.people.first)).present;
        },
        status: 303,
        events: [privileged('auth.signin'), privileged('user.role.changed')],
      },
    ],
    refusal: [
      {
        what: 'an answer presented twice',
        mode: 'sso',
        arrange: async (app) => {
          const returned = await app.returnedFromProvider(app.people.first);
          await returned.present();
          return returned.present;
        },
        status: 303,
        events: [queued('auth.signin', 'failed')],
      },
    ],
  },
  'GET /v1/auth/oidc/logout': {
    success: [
      {
        what: 'after a sign-out',
        mode: 'sso',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          const out = await app.call(session, { method: 'POST', url: '/v1/auth/logout' });
          return () => app.call(undefined, { method: 'GET', url: '/v1/auth/oidc/logout', headers: { cookie: cookieOf(out, 'nbx_oidc_out') } });
        },
        status: 303,
        events: [],
      },
    ],
  },
  'POST /v1/auth/logout': {
    success: [
      {
        what: 'of a signed-in person',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'POST', url: '/v1/auth/logout' });
        },
        status: 204,
        events: [queued('auth.signout')],
      },
    ],
    refusal: [unsigned('POST', '/v1/auth/logout')],
  },
  'GET /v1/me': { success: [signedCall('GET', '/v1/me')], refusal: [unsigned('GET', '/v1/me')] },
  'POST /v1/me/password': {
    success: [passwordChange('with the current password and a code', PASSWORD, 204, [privileged('user.password.change')])],
    refusal: [
      passwordChange('with a wrong current password', WRONG_PASSWORD, 400, []),
      {
        what: 'by a person who has no password here',
        mode: 'sso',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'POST', url: '/v1/me/password', payload: { currentPassword: PASSWORD, code: '000000', newPassword: RECOVERED } });
        },
        status: 403,
        events: [DENIED],
      },
    ],
  },
  'GET /v1/me/preferences': { success: [signedCall('GET', '/v1/me/preferences')], refusal: [unsigned('GET', '/v1/me/preferences')] },
  'PUT /v1/me/preferences': { success: [signedCall('PUT', '/v1/me/preferences', { preferences: { tour: 'completed' } })], refusal: [unsigned('PUT', '/v1/me/preferences', { preferences: { tour: 'completed' } })] },
  'GET /v1/ai/status': { success: [signedCall('GET', '/v1/ai/status')], refusal: [unsigned('GET', '/v1/ai/status')] },
  'GET /v1/evidence-packs/status': { success: [signedCall('GET', '/v1/evidence-packs/status')], refusal: [unsigned('GET', '/v1/evidence-packs/status')] },
};

/** Keeps every writer of the trail waiting until the returned release is called. */
async function holdTrail(database: TestDatabase): Promise<() => Promise<void>> {
  const pool = testPool(database.ownerUrl);
  const held = await pool.connect();
  await held.query('BEGIN');
  await held.query('LOCK TABLE audit_events IN EXCLUSIVE MODE');
  return async () => {
    await held.query('COMMIT');
    held.release(true);
    await pool.end();
  };
}

const settled = (app: Installation) => vi.waitFor(async () => expect(readyResponseSchema.parse((await app.call(undefined, { method: 'GET', url: '/readyz' })).json()).audit.queued).toBe(0), { timeout: 10_000, interval: 50 });

const named = (events: readonly { readonly action: unknown; readonly result: unknown }[]): readonly string[] => events.map((event) => `${String(event.action)} ${String(event.result)}`).sort();

async function addedSince(app: Installation, before: readonly unknown[]): Promise<readonly string[]> {
  const added = await rows(app.database.ownerUrl, 'SELECT action, result FROM audit_events WHERE NOT (id = ANY ($1::uuid[]))', [before]);
  return named(added.map((row) => ({ action: row['action'], result: row['result'] })));
}

/** One call, and the rows it adds: with the answer where the table says the event goes first, and once the writer is let go where it is queued. */
async function prove(call: Call): Promise<void> {
  const app = await install(call.mode ?? 'user_based', { ...INSTALL, ...(call.breakGlass === true ? { breakGlass: true } : {}) });
  const request = await call.arrange(app);
  await settled(app);
  const before = (await rows(app.database.ownerUrl, 'SELECT id FROM audit_events')).map((row) => row['id']);
  const onlyQueued = call.events.length > 0 && call.events.every((event) => event.path === 'queued');
  const release = onlyQueued ? await holdTrail(app.database) : undefined;
  try {
    const answer = await request();
    expect(answer.statusCode, answer.body).toBe(call.status);
    const withTheAnswer = await addedSince(app, before);
    if (release === undefined) expect(withTheAnswer).toEqual(expect.arrayContaining([...named(call.events.filter((event) => event.path !== 'queued'))]));
    else expect(withTheAnswer).toEqual([]);
  } finally {
    await release?.();
  }
  await settled(app);
  expect(await addedSince(app, before)).toEqual(named(call.events));
}

describe('the sign-in, account and status routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    expect(eventProblems(ROUTE_GROUPS.account.rows, CALLS, ROUTE_RULES)).toEqual([]);
  });

  const all = ROUTE_GROUPS.account.rows.flatMap((row) => [...(CALLS[row]?.success ?? []), ...(CALLS[row]?.refusal ?? [])].map((call) => ({ row, call, what: call.what })));

  it.each(all)('$row adds the rows expected: $what', async ({ call }) => {
    await prove(call);
  });

  // the first sign-in writes privileged events beside a queued one, so holding the trail would hold them all
  it('signs a person in for the first time when the database refuses the team change, so that event is not part of the sign-in', async () => {
    const app = await install('sso', INSTALL);
    const present = (await app.returnedFromProvider(app.people.first)).present;
    await settled(app);
    const before = (await rows(app.database.ownerUrl, 'SELECT id FROM audit_events')).map((row) => row['id']);
    const release = await refuseEvents(app.database, ['team.membership.changed']);
    try {
      const answer = await present();
      expect(answer.statusCode, answer.body).toBe(303);
      expect(cookieOf(answer, 'nbx_session')).not.toBe('');
      await settled(app);
      expect(await addedSince(app, before)).toEqual(['auth.signin success', 'user.role.changed success']);
    } finally {
      await release();
    }
  });
});
