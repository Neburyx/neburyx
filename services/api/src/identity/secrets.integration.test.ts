import { openedLinkSchema, readyResponseSchema } from '@neburyx/contracts';
import { totpStepAt } from '@neburyx/ee-auth/testing';
import { CLIENT_SECRET } from '@neburyx/test-idp';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useInstallations, type Installation } from '../testing/installation.js';
import { codeAt, codeOf, LOGIN, PASSWORD, WRONG_PASSWORD, wrongCodeOf } from '../testing/sign-in-rig.js';
import { TOTP_KEY } from '../testing/totp-key.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const REDEEM = '/v1/auth/local/links/redeem';
const CHANGED = 'a changed synthetic phrase of length';
const RECOVERED = 'a recovered synthetic phrase of length';
const REPLACED = 'a replaced synthetic phrase of length';

afterEach(() => void vi.restoreAllMocks());

const PLACES = ['log line', 'audit event', 'table', 'diagnostic'] as const;
type Place = (typeof PLACES)[number];

function ledger() {
  const secrets: { label: string; value: string }[] = [];
  const codes: string[] = [];
  const told: string[] = [];
  const secret = (label: string, value: string | undefined) => {
    expect(value, label).toEqual(expect.stringMatching(/./));
    secrets.push({ label, value: String(value) });
  };
  return {
    secrets,
    codes,
    told,
    secret,
    values: (values: readonly { label: string; value: string }[]) => values.forEach(({ label, value }) => secret(label, value)),
    code: (value: string) => void codes.push(value),
    refusal: (answer: LightMyRequestResponse | string) => void told.push(typeof answer === 'string' ? answer : `${answer.statusCode} ${answer.body} ${JSON.stringify(answer.headers)}`),
    printed: (run: { readonly stdout: string; readonly stderr: string }, delivered: readonly string[] = []) =>
      void told.push(delivered.reduce((text, value) => text.replace(value, ''), run.stdout) + `\n${run.stderr}`),
  };
}
type Ledger = ReturnType<typeof ledger>;

const cookiesOf = (answer: LightMyRequestResponse): string[] => [answer.headers['set-cookie']].flat().filter((line): line is string => typeof line === 'string');
const valueOf = (answer: LightMyRequestResponse, name: string): string => new RegExp(`(?:__Host-)?${name}=([^;]+)`).exec(cookiesOf(answer).join('\n'))?.[1] ?? '';
const pairOf = (answer: LightMyRequestResponse, name: string): string => cookiesOf(answer).find((line) => new RegExp(`^(__Host-)?${name}=`).test(line))?.split(';', 1)[0] ?? '';

async function sessionOf(api: Installation, cookie: string, userId: string) {
  const seen = await api.call(undefined, { method: 'GET', url: '/v1/me', headers: { cookie } });
  expect(seen.statusCode, seen.body).toBe(200);
  const proof = seen.headers['x-neburyx-proof'];
  expect(proof).toEqual(expect.stringMatching(/./));
  return { userId, cookie, proof: String(proof) };
}

async function settled(api: Installation) {
  const audit = async () => readyResponseSchema.parse((await api.call(undefined, { method: 'GET', url: '/readyz' })).json()).audit;
  await vi.waitFor(async () => expect((await audit()).queued).toBe(0), { timeout: 10_000 });
  const { written, failed, dropped } = await audit();
  expect([failed, dropped]).toEqual([0, 0]);
  expect(written).toBeGreaterThan(0);
}

const formsOf = (value: string): string[] => [value, Buffer.from(value).toString('hex'), Buffer.from(value).toString('base64'), Buffer.from(value).toString('base64url')];
const holdsCode = (text: string, code: string): boolean => new RegExp(`(?<![0-9A-Za-z.])${code}(?![0-9A-Za-z])`).test(text);

async function expectNone(api: Installation, held: Ledger, keys: readonly { label: string; value: string }[] = [], only?: Place) {
  await settled(api);
  const where: Record<Place, string> = { 'log line': api.logged(), 'audit event': JSON.stringify(await api.sql('SELECT * FROM audit_events')), table: await api.tables(), diagnostic: held.told.join('\n') };
  for (const place of PLACES.filter((each) => only === undefined || each === only)) {
    const text = where[place];
    if (place !== 'diagnostic' || only === 'diagnostic') expect(text.length, place).toBeGreaterThan(0);
    for (const { label, value } of [...held.secrets, ...keys]) for (const form of formsOf(value)) expect(text.includes(form), `${label} is in a ${place}`).toBe(false);
    for (const code of held.codes) expect(holdsCode(text, code), `a code is in a ${place}`).toBe(false);
  }
}

const withSecret = (value: string, told: readonly string[] = []) => {
  const held = ledger();
  held.secret('a value that is there', value);
  held.told.push(...told);
  return held;
};

async function proveItCanFail(api: Installation, present: Record<Exclude<Place, 'diagnostic'>, string>) {
  for (const place of ['log line', 'audit event', 'table'] as const) {
    const value = present[place];
    expect(value.length, place).toBeGreaterThan(5);
    await expect(expectNone(api, withSecret(value), [], place), place).rejects.toThrow(`is in a ${place}`);
  }
  const refused = ledger();
  refused.refusal(await api.call(undefined, { method: 'GET', url: '/v1/me' }));
  await expect(expectNone(api, withSecret('UNAUTHENTICATED', refused.told), [], 'diagnostic')).rejects.toThrow('is in a diagnostic');
  const shown = ledger();
  shown.printed({ stdout: 'the key is ZQCANARY0001', stderr: '' });
  await expect(expectNone(api, withSecret('ZQCANARY0001', shown.told), [], 'diagnostic')).rejects.toThrow('is in a diagnostic');
  const delivered = ledger();
  delivered.printed({ stdout: 'the key is ZQCANARY0002', stderr: '' }, ['ZQCANARY0002']);
  await expectNone(api, withSecret('ZQCANARY0002', delivered.told), [], 'diagnostic');
  for (const form of [Buffer.from('ZQCANARY0003').toString('hex'), Buffer.from('ZQCANARY0003').toString('base64')]) {
    await expect(expectNone(api, withSecret('ZQCANARY0003', [`stored as ${form}`]), [], 'diagnostic')).rejects.toThrow('is in a diagnostic');
  }
  const coded = ledger();
  coded.code('482913');
  coded.told.push('the code=482913 was refused');
  await expect(expectNone(api, coded, [], 'diagnostic')).rejects.toThrow('a code is in a diagnostic');
}

async function expectActions(api: Installation, expected: readonly string[]) {
  await settled(api);
  const actions = (await api.sql('SELECT DISTINCT action FROM audit_events')).map((row) => String(row['action']));
  expect(actions).toEqual(expect.arrayContaining([...expected]));
}

const firstLineOf = (api: Installation): string => {
  const line: unknown = JSON.parse(api.logged().split('\n')[0] ?? '{}');
  return typeof line === 'object' && line !== null && 'msg' in line ? String(line.msg) : '';
};

describe('what the flows of a user-based installation leave behind', () => {
  it('is no password, code, key, link, session, challenge or proof in any log line, audit event, diagnostic or table', async () => {
    const api = await install('user_based');
    const held = ledger();
    const keys = [{ label: 'authenticator encryption key', value: TOTP_KEY }];
    for (const [label, value] of [['password', PASSWORD], ['wrong password', WRONG_PASSWORD], ['changed password', CHANGED], ['recovered password', RECOVERED]] as const) held.secret(label, value);

    const ada = await api.account('ada.example');
    held.secret('invite link token', ada.token);
    held.secret('invite ticket', ada.ticket);
    held.secret('authenticator key', ada.key);
    held.secret('invite pre-session cookie', ada.redeemed.cookie.split('=')[1]);
    held.secret('invite request proof', ada.redeemed.proof);
    held.code(ada.redeemed.code);

    const person = await api.browser();
    held.secret('pre-session cookie', person.headers.cookie.split('=')[1]);
    held.secret('request proof', person.headers['x-neburyx-proof']);
    const wrongPassword = await person.post(LOGIN, { name: 'ada.example', password: WRONG_PASSWORD });
    expect(wrongPassword.statusCode, wrongPassword.body).toBe(200);
    held.secret('challenge of a wrong password', wrongPassword.json<{ challenge: string }>().challenge);
    const wrongCode = wrongCodeOf(ada.key);
    held.code(wrongCode);
    const afterWrongCode = await person.mfa(await person.login('ada.example'), wrongCode);
    expect(afterWrongCode.statusCode).toBe(400);
    held.refusal(afterWrongCode);
    await ada.forgetCode();
    const challenge = await person.login('ada.example');
    held.secret('login challenge token', challenge);
    const code = codeOf(ada.key);
    held.code(code);
    const signedIn = await person.mfa(challenge, code);
    expect(signedIn.statusCode, signedIn.body).toBe(204);
    held.secret('session token', valueOf(signedIn, 'nbx_session'));
    const session = await sessionOf(api, pairOf(signedIn, 'nbx_session'), ada.id);
    held.secret('session proof', session.proof);
    await expectNone(api, held, keys);

    await ada.forgetCode();
    const changeCode = codeOf(ada.key);
    held.code(changeCode);
    const changed = await api.call(session, { method: 'POST', url: '/v1/me/password', payload: { currentPassword: PASSWORD, code: changeCode, newPassword: CHANGED } });
    expect(changed.statusCode, changed.body).toBe(204);
    held.secret('session token after the change', valueOf(changed, 'nbx_session'));
    const renewedSession = await sessionOf(api, pairOf(changed, 'nbx_session'), ada.id);
    held.secret('session proof after the change', renewedSession.proof);

    const opening = await api.browser();
    held.secret('recovery pre-session cookie', opening.headers.cookie.split('=')[1]);
    held.secret('recovery request proof', opening.headers['x-neburyx-proof']);
    const issue = async (reset: string) => {
      const run = await api.command('recovery-link', '--reset', reset, 'ada.example');
      const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(run.stdout)?.[1];
      expect(token, run.stderr).toBeDefined();
      held.secret(`${reset} recovery link token`, token);
      held.printed(run, [String(token)]);
      return String(token);
    };
    await ada.forgetCode();
    const passwordLink = await issue('password');
    const passwordCode = codeOf(ada.key);
    held.code(passwordCode);
    const reset = await opening.post(REDEEM, { token: passwordLink, password: RECOVERED, code: passwordCode });
    expect(reset.statusCode, reset.body).toBe(204);
    const authenticatorLink = await issue('authenticator');
    const opened = openedLinkSchema.parse((await opening.post(REDEEM, { token: authenticatorLink })).json());
    if (opened.purpose !== 'mfa_reset') throw new Error('the link opens the reset of the authenticator');
    held.secret('recovery ticket', opened.ticket);
    held.secret('new authenticator key', opened.authenticator.key);
    await ada.forgetCode();
    const newCode = codeOf(opened.authenticator.key);
    held.code(newCode);
    const finished = await opening.post(REDEEM, { token: authenticatorLink, currentPassword: RECOVERED, code: newCode, ticket: opened.ticket });
    expect(finished.statusCode, finished.body).toBe(204);
    await expectNone(api, held, keys);

    const outstanding = await api.command('invite', '--role', 'investigator', 'cara.example');
    const outstandingToken = /#t=([A-Za-z0-9_-]{43})$/m.exec(outstanding.stdout)?.[1];
    held.secret('outstanding invite link token', outstandingToken);
    held.printed(outstanding, [String(outstandingToken)]);
    await expectNone(api, held, keys);
    const disabledInvite = await api.command('disable', 'cara.example');
    expect(disabledInvite.code, disabledInvite.stderr).toBe(0);
    held.printed(disabledInvite);
    const refusedLink = await (await api.browser()).post(REDEEM, { token: outstandingToken });
    expect(refusedLink.statusCode).toBeGreaterThanOrEqual(400);
    held.refusal(refusedLink);

    await ada.forgetCode();
    const again = await api.browser();
    held.secret('recovered sign-in pre-session cookie', again.headers.cookie.split('=')[1]);
    const againChallenge = await again.login('ada.example', RECOVERED);
    held.secret('recovered sign-in challenge', againChallenge);
    const againCode = codeOf(opened.authenticator.key);
    held.code(againCode);
    const againIn = await again.mfa(againChallenge, againCode);
    expect(againIn.statusCode, againIn.body).toBe(204);
    held.secret('recovered session token', valueOf(againIn, 'nbx_session'));
    const recovered = await sessionOf(api, pairOf(againIn, 'nbx_session'), ada.id);
    held.secret('recovered session proof', recovered.proof);
    await expectNone(api, held, keys);

    const disabledRun = await api.command('disable', '--id', ada.id);
    expect(disabledRun.code, disabledRun.stderr).toBe(0);
    held.printed(disabledRun);
    const refused = await api.browser();
    held.secret('refused pre-session cookie', refused.headers.cookie.split('=')[1]);
    held.secret('refused request proof', refused.headers['x-neburyx-proof']);
    const afterDisable = await refused.post(LOGIN, { name: 'ada.example', password: RECOVERED });
    expect(afterDisable.statusCode).toBe(200);
    const refusedChallenge = afterDisable.json<{ challenge?: string }>().challenge;
    if (refusedChallenge !== undefined) held.secret('challenge after the disable', refusedChallenge);
    const refusedCode = codeOf(opened.authenticator.key);
    held.code(refusedCode);
    const refusedSignIn = await refused.mfa(refusedChallenge ?? 'none', refusedCode);
    expect(refusedSignIn.statusCode).toBeGreaterThanOrEqual(400);
    held.refusal(refusedSignIn);
    const revoked = await api.call(recovered, { method: 'GET', url: '/v1/me' });
    expect(revoked.statusCode).toBe(401);
    held.refusal(revoked);

    expect(held.told.length).toBeGreaterThan(0);
    await expectNone(api, held, keys);
    await expectActions(api, ['auth.signin', 'access.denied']);
    await proveItCanFail(api, { 'log line': firstLineOf(api), 'audit event': ada.id, table: 'ada.example' });
  });
});

describe('what the flows of a single sign-on installation leave behind', () => {
  it('is no client secret, state, nonce, verifier, session token, key, password or code in any log line, audit event, diagnostic or table', async () => {
    const api = await install('sso', { breakGlass: true });
    const held = ledger();
    const exchanges: { form: URLSearchParams; authorization: string; response: unknown }[] = [];
    const real = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const answer = await real(input, init);
      if (url.startsWith(api.issuer) && url.endsWith('/token')) exchanges.push({ form: new URLSearchParams(String(init?.body ?? '')), authorization: new Headers(init?.headers).get('authorization') ?? '', response: await answer.clone().json() });
      return answer;
    });
    held.secret('client secret', CLIENT_SECRET);
    held.secret('authenticator encryption key', TOTP_KEY);

    const attempt = async (subject: string) => {
      const returned = await api.returnedFromProvider(subject);
      held.secret('state', returned.authorizationUrl.searchParams.get('state') ?? '');
      held.secret('nonce', returned.authorizationUrl.searchParams.get('nonce') ?? '');
      held.secret('binding cookie', returned.binding.split('=')[1]);
      held.secret('pre-session cookie', returned.headers.cookie.split('=')[1]);
      held.secret('request proof', returned.headers['x-neburyx-proof']);
      const authorizationCode = returned.address.searchParams.get('code') ?? '';
      held.secret('authorization code', authorizationCode);
      const answer = await returned.present();
      const exchange = exchanges.find((each) => each.form.get('code') === authorizationCode);
      expect(exchange, `${subject}: the application exchanged the code at the provider`).toBeDefined();
      held.secret('code verifier', exchange?.form.get('code_verifier') ?? '');
      const basic = /^Basic (.+)$/.exec(exchange?.authorization ?? '')?.[1];
      if (basic !== undefined) held.values([{ label: 'client credential header', value: basic }, { label: 'client credential decoded', value: Buffer.from(basic, 'base64').toString() }]);
      const given = exchange?.response;
      if (typeof given === 'object' && given !== null) for (const [name, value] of Object.entries(given)) if (/token$/.test(name) && typeof value === 'string') held.secret(`provider ${name}`, value);
      return answer;
    };

    const first = await attempt(api.people.first);
    const cookie = pairOf(first, 'nbx_session');
    expect(cookie, String(first.headers['location'])).not.toBe('');
    held.secret('session token', valueOf(first, 'nbx_session'));
    const [firstUser] = await api.sql('SELECT id FROM users WHERE issuer = $1 AND subject = $2', [api.issuer, api.people.first]);
    const session = await sessionOf(api, cookie, String(firstUser?.['id']));
    held.secret('session proof', session.proof);
    await expectNone(api, held);

    const out = await api.call(session, { method: 'POST', url: '/v1/auth/logout' });
    expect(out.statusCode, out.body).toBe(204);
    held.secret('sign-out value', valueOf(out, 'nbx_oidc_out'));
    const away = await api.call(undefined, { method: 'GET', url: '/v1/auth/oidc/logout', headers: { cookie: pairOf(out, 'nbx_oidc_out') } });
    expect(String(away.headers['location']).startsWith(`${api.issuer}/`)).toBe(true);
    held.refusal(away);

    const second = await attempt(api.people.second);
    const [secondUser] = await api.sql('SELECT id FROM users WHERE issuer = $1 AND subject = $2', [api.issuer, api.people.second]);
    held.secret('second session token', valueOf(second, 'nbx_session'));
    held.printed(await api.command('disable', '--id', String(secondUser?.['id'])));
    const sessionsBefore = (await api.sessions()).length;
    const disabled = await attempt(api.people.second);
    expect(pairOf(disabled, 'nbx_session')).toBe('');
    expect(await api.sessions()).toHaveLength(sessionsBefore);
    held.refusal(disabled);

    const account = await api.makeBreakGlass('emergency.admin');
    held.secret('break-glass password', account.password);
    held.secret('break-glass authenticator key', account.key);
    held.printed({ stdout: account.printed, stderr: '' }, [account.key]);
    await api.stopProvider();
    await api.restart();
    const slowed = await api.browser({ forwardedFor: '192.0.2.9' });
    held.secret('wrong-password pre-session cookie', slowed.headers.cookie.split('=')[1]);
    held.secret('wrong-password request proof', slowed.headers['x-neburyx-proof']);
    held.secret('wrong password', WRONG_PASSWORD);
    const challenge = await slowed.login(account.login, WRONG_PASSWORD);
    held.secret('challenge of a wrong password', challenge);
    const wrongCode = wrongCodeOf(account.key);
    held.code(wrongCode);
    const afterWrongCode = await slowed.mfa(challenge, wrongCode);
    expect(afterWrongCode.statusCode).toBe(400);
    held.refusal(afterWrongCode);

    const signedIn = await account.signIn();
    held.secret('break-glass session token', signedIn.cookie.split('=')[1]);
    held.secret('break-glass session proof', signedIn.proof);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
    const changeCode = codeAt(account.key, totpStepAt(new Date()));
    held.code(changeCode);
    const changed = await api.call(signedIn, { method: 'POST', url: '/v1/me/password', payload: { currentPassword: account.password, code: changeCode, newPassword: CHANGED } });
    vi.useRealTimers();
    expect(changed.statusCode, changed.body).toBe(204);
    held.secret('changed password', CHANGED);
    held.secret('break-glass session token after the change', valueOf(changed, 'nbx_session'));
    const unlocked = await api.command('break-glass', 'unlock');
    expect([unlocked.code, unlocked.stderr]).toEqual([0, '']);
    held.printed(unlocked);
    const replaced = await api.makeBreakGlass('emergency.admin', REPLACED, ['create', '--replace']);
    held.secret('replaced password', REPLACED);
    held.secret('replaced authenticator key', replaced.key);
    held.printed({ stdout: replaced.printed, stderr: '' }, [replaced.key]);
    held.values(account.issued.values);
    held.values(replaced.issued.values);
    for (const typed of [...account.issued.codes, ...replaced.issued.codes]) held.code(typed);

    expect(held.told.length).toBeGreaterThan(0);
    await expectNone(api, held);
    await expectActions(api, ['auth.signin', 'auth.break_glass.signin']);
    await proveItCanFail(api, { 'log line': firstLineOf(api), 'audit event': session.userId, table: api.people.first });
  });
});
