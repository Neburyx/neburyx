import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { openedInviteSchema, openedLinkSchema } from '@neburyx/contracts';
import { totpStepAt } from '@neburyx/ee-auth/testing';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { rows } from '../../../services/api/src/testing/database.js';
import { MODES, type Installation, type Mode, type Session } from '../../../services/api/src/testing/installation.js';
import { codeAt, codeOf, LOGIN, PASSWORD, WRONG_PASSWORD, wrongCodeOf } from '../../../services/api/src/testing/sign-in-rig.js';
import { expectNothingMarked } from './marked-events.js';
import { useMarkedInstallations } from './marked-installations.js';
import { refuseEvents } from './refusing.js';
import { callsOf, DENIED, privileged, proveCall, proveWaits, waitedOn, queued, settled, unsigned, type Answer, type Call, type Calls } from './route-calls.js';
import { documentProblems, eventProblems, type Expected } from './route-events.js';
import { ROUTE_GROUPS } from './route-groups.js';

const GUIDE = readFileSync(new URL('../../../docs/audit-events.md', import.meta.url), 'utf8');

const install = useMarkedInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const REDEEM = '/v1/auth/local/links/redeem';
const VERIFY = '/v1/auth/links/verify';
const LINK_SECRET = 'NEBURYX_TEST_LINK_SECRET';
const RECOVERED = marked('a recovered synthetic phrase of length');
/** The sign-in names the cases type; each holds the marker, as the name of the person signed in does. */
const ADA = marked('ada.example');
const CARA = marked('cara.example');
const GLASS = marked('glass.example');
const NOT_A_TOKEN = marked('A'.repeat(38));
// long enough for a queued event to wait out a held writer without being given up
const INSTALL = { links: { secret_env: LINK_SECRET }, env: { [LINK_SECRET]: randomBytes(32).toString('base64'), NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '60000' } };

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
  const account = await app.account(ADA);
  const person = await app.browser();
  const answer = await person.mfa(await person.login(ADA), codeOf(account.key));
  expect(answer.statusCode, answer.body).toBe(204);
  const cookie = cookieOf(answer, 'nbx_session');
  const me = await app.call({ userId: account.id, cookie, proof: '' }, { method: 'GET', url: '/v1/me' });
  await account.forgetCode();
  return { account, session: { userId: account.id, cookie, proof: String(me.headers['x-neburyx-proof']) } satisfies Session };
}

const FOREIGN = { 'sec-fetch-site': 'cross-site', origin: 'https://elsewhere.example' };

const askedWith = (mode: Mode, what: string, headers: Readonly<Record<string, string>>): Call => ({
  what: `${what}, ${mode}`,
  mode,
  arrange: async (app) => () => app.call(undefined, { method: 'GET', url: '/v1/me', headers }),
  status: 401,
  events: [DENIED],
});

/** The cookie of a person who was signed in, sent after the statement has ended their session. */
const askedAsWhom = (mode: Mode, what: string, ending: string): Call => ({
  what: `${what}, ${mode}`,
  mode,
  arrange: async (app) => {
    const session = await app.signIn(app.people.first);
    await rows(app.database.ownerUrl, ending);
    return () => app.call(session, { method: 'GET', url: '/v1/me' });
  },
  status: 401,
  events: [DENIED],
});

const asked = (url: string): Call => ({ what: 'asked', arrange: async (app) => () => app.call(undefined, { method: 'GET', url }), status: 200, events: [] });

const signedCall = (method: 'GET' | 'PUT', url: string, payload?: object, answered?: Call['answered']): Call => ({
  what: 'of a signed-in person',
  arrange: async (app) => {
    const session = await app.signIn(app.people.first);
    return () => app.call(session, { method, url, ...(payload === undefined ? {} : { payload }) });
  },
  status: 200,
  events: [],
  ...(answered === undefined ? {} : { answered }),
});

const mfaCall = (what: string, event: Expected, breakGlass: boolean, right: boolean): Call => ({
  what,
  // the break-glass account exists only beside single sign-on
  ...(breakGlass ? { mode: 'sso' as const, breakGlass } : {}),
  arrange: async (app) => {
    const person = await app.browser();
    if (breakGlass) {
      const made = await app.makeBreakGlass(GLASS);
      const challenge = await person.login(made.login, made.password);
      return () => person.mfa(challenge, right ? codeAt(made.key, totpStepAt(new Date()) + 1) : wrongCodeOf(made.key));
    }
    const account = await app.account(ADA);
    const challenge = await person.login(ADA);
    return () => person.mfa(challenge, right ? codeOf(account.key) : wrongCodeOf(account.key));
  },
  status: right ? 204 : 400,
  events: [event],
});

const recovery = (reset: 'password' | 'authenticator'): Call => ({
  what: `a recovery link for the ${reset}`,
  arrange: async (app) => {
    const account = await app.account(ADA);
    const token = tokenIn((await app.command('recovery-link', '--reset', reset, ADA)).stdout);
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

/** A sign-in from the identity provider answers a redirect either way: one that was not recorded leads back to the sign-in page as failed, with no session. */
const refusedSignIn = (answer: Answer): void => {
  const trace = String(answer.headers['x-trace-id']);
  expect([answer.statusCode, answer.headers['location']], answer.body).toEqual([303, `/signin?outcome=failed&traceId=${trace}`]);
  expect([answer.headers['set-cookie']].flat().filter((line) => /nbx_session=[^;]/u.test(String(line)))).toEqual([]);
};

const SIGN_IN_UNRECORDED = { 'auth.signin success': refusedSignIn, 'user.role.changed success': refusedSignIn };

const CALLS: Calls = {
  'GET /healthz': { success: [asked('/healthz')] },
  'GET /readyz': { success: [asked('/readyz')] },
  'GET /v1/auth/sign-in': { success: [asked('/v1/auth/sign-in')] },
  'POST /v1/auth/local/login': {
    success: [
      {
        what: 'of a name and its password',
        arrange: async (app) => {
          await app.account(ADA);
          const person = await app.browser();
          return () => person.post(LOGIN, { name: ADA, password: PASSWORD });
        },
        status: 200,
        events: [],
      },
    ],
    refusal: [{ what: 'with no proof', arrange: async (app) => () => app.call(undefined, { method: 'POST', url: LOGIN, payload: { name: ADA, password: PASSWORD } }), status: 403, events: [DENIED] }],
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
          const token = tokenIn((await app.command('invite', '--role', 'investigator', CARA)).stdout);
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
          return () => person.post(REDEEM, { token: NOT_A_TOKEN });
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
          return () => app.call(session, { method: 'POST', url: VERIFY, payload: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1', expires: '1', signature: NOT_A_TOKEN } });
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
        unrecorded: SIGN_IN_UNRECORDED,
        arrange: async (app) => (await app.returnedFromProvider(app.people.first)).present,
        status: 303,
        // a new person's role is given by the groups, so the first sign-in records it beside the teams
        events: [privileged('auth.signin'), privileged('user.role.changed'), queued('team.membership.changed')],
      },
      {
        what: 'a sign-in that gives another role',
        mode: 'sso',
        unrecorded: SIGN_IN_UNRECORDED,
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
  // the one refusal that leaves no event is of a request with no credential; each other refusal of the same route leaves one
  'GET /v1/me': {
    success: [signedCall('GET', '/v1/me', undefined, (answer) => expect(answer.body).toContain(ADA))],
    refusal: MODES.flatMap((mode) => [
      { ...unsigned('GET', '/v1/me'), what: `with no credential, ${mode}`, mode, events: [] },
      askedAsWhom(mode, 'with a session that has expired', "UPDATE sessions SET expires_at = now() - interval '1 minute', idle_expires_at = now() - interval '1 minute'"),
      askedAsWhom(mode, 'with a session that was revoked', 'UPDATE sessions SET revoked_at = now()'),
      askedWith(mode, 'with a session cookie that is no token', { cookie: '__Host-nbx_session=not-a-token' }),
      askedWith(mode, 'with an empty session cookie', { cookie: '__Host-nbx_session=' }),
      askedWith(mode, 'with a session nobody was given', { cookie: `__Host-nbx_session=${'A'.repeat(43)}` }),
      askedWith(mode, 'with a session cookie of the other name', { cookie: `nbx_session=${'A'.repeat(43)}` }),
      askedWith(mode, 'with a credential of another kind', { authorization: 'Bearer synthetic' }),
      // an origin is looked at only for a request that carries a session: without one it is the same unrecorded refusal
      { ...askedWith(mode, 'with no credential, from another site', FOREIGN), events: [] },
      {
        ...askedWith(mode, 'with a live session, from another site', FOREIGN),
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'GET', url: '/v1/me', headers: FOREIGN });
        },
        status: 403,
      },
    ]),
  },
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
  'GET /v1/admin/ai-data': {
    success: [
      {
        what: 'by an Administrator',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
          return () => app.call(session, { method: 'GET', url: '/v1/admin/ai-data' });
        },
        status: 200,
        events: [],
      },
    ],
    refusal: [
      unsigned('GET', '/v1/admin/ai-data'),
      {
        what: 'without the Administrator role',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'GET', url: '/v1/admin/ai-data' });
        },
        status: 403,
        events: [DENIED],
      },
    ],
  },
  'GET /v1/admin/settings': {
    success: [
      {
        what: 'by an Administrator',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
          return () => app.call(session, { method: 'GET', url: '/v1/admin/settings' });
        },
        status: 200,
        events: [],
      },
    ],
    refusal: [
      unsigned('GET', '/v1/admin/settings'),
      {
        what: 'without the Administrator role',
        arrange: async (app) => {
          const session = await app.signIn(app.people.first);
          return () => app.call(session, { method: 'GET', url: '/v1/admin/settings' });
        },
        status: 403,
        events: [DENIED],
      },
    ],
  },
  'GET /v1/evidence-packs/status': { success: [signedCall('GET', '/v1/evidence-packs/status')], refusal: [unsigned('GET', '/v1/evidence-packs/status')] },
};

/** Rows that write nothing and turn nobody away. */
const NOT_REFUSED = {
  'GET /healthz': 'a probe that asks for no session and takes no input',
  'GET /readyz': 'a probe that asks for no session and takes no input',
  'GET /v1/auth/sign-in': 'answered to anyone, signed in or not',
  'GET /v1/auth/oidc/logout': 'a redirect answered to anyone',
};

describe('the sign-in, account and status routes', () => {
  it('have a call for each row, which expects what the table says', () => {
    expect(eventProblems(ROUTE_GROUPS.account.rows, CALLS, ROUTE_RULES)).toEqual([]);
  });

  it('expect, refusals included, only what the events table says, and are refused at each row', () => {
    expect(documentProblems(ROUTE_GROUPS.account.rows, CALLS, GUIDE, ROUTE_RULES, NOT_REFUSED)).toEqual([]);
  });

  it.each(callsOf(ROUTE_GROUPS.account.rows, CALLS))('$row adds the rows expected: $what', async ({ call }) => {
    const app = await install(call.mode ?? 'user_based', { ...INSTALL, ...(call.breakGlass === true ? { breakGlass: true } : {}) });
    await proveCall(app, call);
  });

  it.each(waitedOn(ROUTE_GROUPS.account.rows, CALLS))('$row ($what) does not answer before $written is stored', async ({ call, written }) => {
    await proveWaits(await install(call.mode ?? 'user_based', { ...INSTALL, ...(call.breakGlass === true ? { breakGlass: true } : {}) }), call, written);
  });
});

describe('the check of when a row is written', () => {
  const signedOut = (request: (app: Installation, signOut: () => Promise<Answer>) => Promise<Answer>): Call => ({
    what: 'a sign-out',
    arrange: async (app) => {
      const session = await app.signIn(app.people.first);
      return () => request(app, () => app.call(session, { method: 'POST', url: '/v1/auth/logout' }));
    },
    status: 204,
    events: [queued('auth.signout')],
  });

  it('fails a call whose answer waits for a queued row', async () => {
    const waitsForIt = signedOut(async (app, signOut) => {
      const answer = await signOut();
      await settled(app);
      return answer;
    });
    await expect(proveCall(await install('user_based', INSTALL), waitsForIt)).rejects.toThrow('the answer waits for a row that is only queued');
  });

  it('fails a call that answers after other work, without waiting for the row it says is written first', async () => {
    let behind: Promise<unknown> = Promise.resolve();
    const doesNotWait = signedOut(async (app, signOut) => {
      behind = signOut();
      return app.call(undefined, { method: 'GET', url: '/readyz' });
    });
    const app = await install('user_based', INSTALL);
    await expect(proveWaits(app, { ...doesNotWait, status: 200 }, 'auth.signout success')).rejects.toThrow('answered without auth.signout success stored');
    await behind;
    // nor does an answer of its own stand in for the wait
    const excused = { ...doesNotWait, status: 200, unrecorded: { 'auth.signout success': () => undefined } };
    await expect(proveWaits(await install('user_based', INSTALL), excused, 'auth.signout success')).rejects.toThrow('auth.signout success was not waited for');
    await behind;
  });
});

describe('the pages a person opens before they have signed in', () => {
  it.each(MODES)('leave no denial in the Overview count, %s', async (mode) => {
    const app = await install(mode, INSTALL);
    const administrator = await app.signIn(app.people.first);
    await app.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [administrator.userId]);
    const denied = async (): Promise<unknown> => {
      await settled(app);
      const answer = await app.call(administrator, { method: 'GET', url: '/v1/admin/overview' });
      expect(answer.statusCode, answer.body).toBe(200);
      return answer.json<{ denied: { count: number } }>().denied.count;
    };
    /** What a page asks first: how to sign in, and whether anyone is, with the cookie the first answer set. */
    const page = async () => {
      const visitor = await app.browser();
      const me = await app.call(undefined, { method: 'GET', url: '/v1/me', headers: { cookie: visitor.headers.cookie } });
      expect(me.statusCode, me.body).toBe(401);
      return visitor;
    };
    await page();
    if (mode === 'user_based') {
      const token = tokenIn((await app.command('invite', '--role', 'investigator', CARA)).stdout);
      const opened = await (await page()).post(REDEEM, { token });
      expect(opened.statusCode, opened.body).toBe(200);
    }
    expect(await denied()).toBe(0);
    // the same question of another route is a refusal as before
    expect((await app.call(undefined, { method: 'GET', url: '/v1/me/preferences' })).statusCode).toBe(401);
    expect(await denied()).toBe(1);
  });
});
