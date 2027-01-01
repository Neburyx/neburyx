import { adminRecoveryLinkSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { held, inTurn } from '../testing/held-row.js';
import { codeOf, PASSWORD } from '../testing/sign-in-rig.js';
import { useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

async function started(mode: Mode = 'user_based') {
  const site = await install(mode);
  const admin = await site.signIn(site.people.first);
  const other = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
  await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [other.userId]);
  return { site, admin, other };
}

const issue = (site: Installation, by: Session, id: string, verb = 'reset-password', payload: object = {}) => site.call(by, { method: 'POST', url: `/v1/admin/users/${id}/${verb}`, payload });
const tokenOf = (answer: { json: () => unknown }): string => /\/recover#t=([A-Za-z0-9_-]{43})$/.exec(adminRecoveryLinkSchema.parse(answer.json()).link)?.[1] ?? '';
const openLinks = (site: Installation) => site.sql("SELECT purpose, user_id, created_by, round(extract(epoch FROM expires_at - created_at) / 3600)::int AS hours FROM user_invites WHERE purpose <> 'invite' AND used_at IS NULL AND revoked_at IS NULL ORDER BY purpose");
const events = (site: Installation) => site.sql("SELECT action, actor_id, actor_role, resource_type FROM audit_events WHERE action IN ('user.password_reset', 'user.authenticator_reset') ORDER BY action");
const statusOfMe = async (site: Installation, session: Session): Promise<number> => (await site.call(session, { method: 'GET', url: '/v1/me' })).statusCode;
const opened = async (site: Installation, token: string) => (await (await site.browser()).post('/v1/auth/local/links/redeem', { token })).json() as Record<string, unknown>;

describe('a password-reset link issued from the Users page', () => {
  it('is one link of 72 hours under the Administrator, ends the sessions and the lockout and replaces the earlier link', async () => {
    const { site, admin, other } = await started();
    const earlier = tokenOf(await issue(site, admin, other.userId));
    await site.sql("UPDATE local_credentials SET failed_attempts = 5, locked_until = now() + interval '1 hour' WHERE user_id = $1", [other.userId]);

    const answer = await issue(site, admin, other.userId);

    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(await openLinks(site)).toEqual([{ purpose: 'password_reset', user_id: other.userId, created_by: admin.userId, hours: 72 }]);
    expect(await statusOfMe(site, other)).toBe(401);
    expect(await statusOfMe(site, admin)).toBe(200);
    expect(await site.sql('SELECT failed_attempts, locked_until FROM local_credentials WHERE user_id = $1', [other.userId])).toEqual([{ failed_attempts: 0, locked_until: null }]);
    const event = { action: 'user.password_reset', actor_id: admin.userId, actor_role: 'administrator', resource_type: 'user_invite' };
    expect(await events(site)).toEqual([event, event]);
    expect(await opened(site, earlier)).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('is in its one answer and nowhere else, and asks for the authenticator code when redeemed', async () => {
    const { site, admin, other } = await started();

    const answer = await issue(site, admin, other.userId);
    const token = tokenOf(answer);

    expect(token).toHaveLength(43);
    const stored = JSON.stringify([await site.sql('SELECT * FROM audit_events'), await site.sql('SELECT * FROM user_invites')]);
    expect(stored).not.toContain(token);
    const listed = await site.call(admin, { method: 'GET', url: '/v1/admin/users' });
    const invites = await site.call(admin, { method: 'GET', url: '/v1/admin/invites' });
    expect(listed.body + invites.body).not.toContain(token);
    expect(Object.keys(await opened(site, token))).toEqual(['purpose', 'expiresAt']);
  });
});

describe('an authenticator-reset link issued from the Users page', () => {
  it('stops the open password link, asks for the current password and is recorded under the Administrator', async () => {
    const { site, admin, other } = await started();
    const password = tokenOf(await issue(site, admin, other.userId));

    const answer = await issue(site, admin, other.userId, 'reset-mfa');

    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(await openLinks(site)).toEqual([{ purpose: 'mfa_reset', user_id: other.userId, created_by: admin.userId, hours: 72 }]);
    expect(await opened(site, password)).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(await opened(site, tokenOf(answer))).toMatchObject({ purpose: 'mfa_reset', authenticator: { key: expect.any(String) } });
    expect(await events(site)).toContainEqual({ action: 'user.authenticator_reset', actor_id: admin.userId, actor_role: 'administrator', resource_type: 'user_invite' });
  });

  it('is made where the key cannot open the authenticator, as it replaces it', async () => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE local_credentials SET totp_secret = set_byte(totp_secret, 20, (get_byte(totp_secret, 20) + 1) % 256) WHERE user_id = $1", [other.userId]);

    expect((await issue(site, admin, other.userId, 'reset-mfa')).statusCode).toBe(200);
  });
});

const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
const refusing = async (site: Installation, action: string): Promise<void> => {
  await site.sql(`CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
  await site.sql('CREATE TRIGGER refuse_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_events()');
};
/** Every link, session and lockout: what a refused issue must leave as it was. */
const state = async (site: Installation) => ({
  links: await site.sql('SELECT id, revoked_at, used_at FROM user_invites ORDER BY id'),
  sessions: await site.sql('SELECT user_id FROM sessions WHERE revoked_at IS NULL ORDER BY user_id'),
  credentials: await site.sql('SELECT user_id, credential_version, failed_attempts, locked_until FROM local_credentials ORDER BY user_id'),
});

describe('an issue that is refused or fails', () => {
  it.each(['user.password_reset', 'user.authenticator_reset'])('makes no link, keeps the earlier one and every session when %s cannot be stored', async (action) => {
    const { site, admin, other } = await started();
    const earlier = tokenOf(await issue(site, admin, other.userId));
    // the earlier issue ended this session, and the refused one must leave a live session as it is
    await site.sql('UPDATE sessions SET revoked_at = NULL WHERE user_id = $1', [other.userId]);
    expect(await statusOfMe(site, other)).toBe(200);
    await refusing(site, action);
    const before = await state(site);
    const verb = action === 'user.password_reset' ? 'reset-password' : 'reset-mfa';

    expect(failure(await issue(site, admin, other.userId, verb))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);

    expect(await state(site)).toEqual(before);
    expect(await statusOfMe(site, other)).toBe(200);
    expect(await opened(site, earlier)).toMatchObject({ purpose: 'password_reset' });
  });

  it('is refused for the caller themself, a disabled account and accounts the page does not list, and changes nothing', async () => {
    const { site, admin, other } = await started();
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status, break_glass) VALUES ('0192f000-0000-7000-8000-0000000000e1', 'local', 'emergency', 'Emergency', 'administrator', 'active', true)");
    const [seeded] = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
    const before = await state(site);

    expect(failure(await issue(site, admin, admin.userId.toUpperCase()))).toEqual([409, 'CONFLICT', 'not-editable']);
    for (const id of ['0192f000-0000-7000-8000-0000000000ff', '0192f000-0000-7000-8000-0000000000e1', String(seeded?.['id']), 'not-an-id']) {
      expect(failure(await issue(site, admin, id)), id).toEqual([404, 'NOT_FOUND', undefined]);
    }
    expect(failure(await issue(site, admin, other.userId, 'reset-password', { more: true }))).toEqual([400, 'INVALID_REQUEST', undefined]);
    expect(failure(await issue(site, other, admin.userId))).toEqual([403, 'ACCESS_DENIED', undefined]);
    expect(await state(site)).toEqual(before);
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
    expect(failure(await issue(site, admin, other.userId))).toEqual([409, 'CONFLICT', 'account-disabled']);
    expect((await state(site)).links).toEqual(before.links);
    expect(await events(site)).toEqual([]);
  });

  it('is not there under single sign-on', async () => {
    const { site, admin, other } = await started('sso');
    expect(failure(await issue(site, admin, other.userId))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(await events(site)).toEqual([]);
  });

  it('says the key must be checked where it cannot open the authenticator, and keeps the sessions', async () => {
    const { site, admin, other } = await started();
    const earlier = tokenOf(await issue(site, admin, other.userId, 'reset-mfa'));
    await site.sql("UPDATE local_credentials SET totp_secret = set_byte(totp_secret, 20, (get_byte(totp_secret, 20) + 1) % 256) WHERE user_id = $1", [other.userId]);
    const before = await state(site);

    expect(failure(await issue(site, admin, other.userId))).toEqual([409, 'CONFLICT', 'key-mismatch']);

    expect(await state(site)).toEqual(before);
    expect(await opened(site, earlier)).toMatchObject({ purpose: 'mfa_reset' });
  });

  it.each([
    ['demoted', "UPDATE users SET role = 'viewer' WHERE id = $1", [409, 'CONFLICT', 'read-access-changed']],
    ['disabled', "UPDATE users SET status = 'disabled' WHERE id = $1", [401, 'UNAUTHENTICATED', undefined]],
  ])('looks at the caller again under the lock, and makes no link for one %s while the issue waited', async (_how, change, refusal) => {
    const { site, admin, other } = await started();
    const before = await state(site);
    const [answer] = await held(site, admin.userId, 1, () => [issue(site, admin, other.userId)], change);
    expect(answer && failure(answer)).toEqual(refusal);
    expect((await state(site)).links).toEqual(before.links);
  });

  it('leaves exactly one link open after two issues at the same moment', async () => {
    const { site, admin, other } = await started();
    const answers = await held(site, other.userId, 2, () => [issue(site, admin, other.userId), issue(site, admin, other.userId)]);
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    expect(await openLinks(site)).toHaveLength(1);
  });

  const changes = [
    ['disable', (site: Installation, by: Session, id: string, version: number) => site.call(by, { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: version } })],
    ['demotion', (site: Installation, by: Session, id: string, version: number) => site.call(by, { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role: 'viewer', expectedVersion: version } })],
  ] as const;
  const versionOf = async (site: Installation, id: string): Promise<number> => Number((await site.sql('SELECT account_version AS version FROM users WHERE id = $1', [id]))[0]?.['version']);
  /** Both are administrators, so that either can change the other. */
  const two = async () => {
    const world = await started();
    await world.site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [world.other.userId]);
    return world;
  };
  /** An authenticator-reset link opened in a browser of its own, ready to be finished with the person's password. */
  const ready = async (site: Installation, token: string) => {
    const browser = await site.browser();
    const link = (await browser.post('/v1/auth/local/links/redeem', { token })).json() as { authenticator: { key: string }; ticket: string };
    return () => browser.post('/v1/auth/local/links/redeem', { token, currentPassword: PASSWORD, code: codeOf(link.authenticator.key), ticket: link.ticket });
  };

  const REDEEMED = ['user.password_reset.redeem', 'user.authenticator_reset.redeem', 'user.recovery_link.revoke', 'user.disable', 'user.role.changed'];
  /** The events of a race, in the order written, without the one of the link that was issued before it began. */
  const raced = async (site: Installation, since: readonly string[]) => (await site.sql('SELECT action FROM audit_events WHERE action = ANY($1) ORDER BY id', [[...REDEEMED, ...since]])).map((row) => row['action']);
  const account = (site: Installation, id: string) => site.sql('SELECT role, status FROM users WHERE id = $1', [id]);
  const after = { disable: { role: 'administrator', status: 'disabled' }, demotion: { role: 'viewer', status: 'active' } };
  /** What the change takes once it has both rows: the live sessions of the person it changes. */
  const sessionsOf = (id: string) => ({ text: 'SELECT 1 FROM sessions WHERE user_id = $1 AND revoked_at IS NULL FOR UPDATE', values: [id] });

  it.each(changes)('is issued beside the %s of the person it is for, in either order', async (name, change) => {
    for (const first of ['issue', 'change'] as const) {
      const { site, admin, other } = await two();
      const version = await versionOf(site, other.userId);
      const acts = { issue: () => issue(site, admin, other.userId), change: () => change(site, admin, other.userId, version) };
      const hold = first === 'issue' ? { text: 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', values: [other.userId] } : sessionsOf(other.userId);
      const answers = await inTurn(site, hold, first === 'issue' ? [acts.issue, acts.change] : [acts.change, acts.issue]);

      const [issuing, changing] = first === 'issue' ? answers : [answers[1], answers[0]];
      const refused = first === 'change' && name === 'disable';
      expect(changing?.statusCode, first).toBe(200);
      if (refused) expect(issuing && failure(issuing), first).toEqual([409, 'CONFLICT', 'account-disabled']);
      else expect(issuing?.statusCode, first).toBe(200);
      expect(await account(site, other.userId), first).toEqual([after[name]]);
      // a disable ends the link made before it; a demotion leaves a link made for the person
      expect(await openLinks(site), first).toHaveLength(name === 'demotion' ? 1 : 0);
      const changed = name === 'disable' ? 'user.disable' : 'user.role.changed';
      expect(await raced(site, ['user.password_reset']), first).toEqual(refused ? [changed] : first === 'issue' ? ['user.password_reset', changed] : [changed, 'user.password_reset']);
    }
  });

  it.each(changes)('is redeemed beside the %s of the person it is for, in either order', async (name, change) => {
    for (const first of ['redeem', 'change'] as const) {
      const { site, admin, other } = await two();
      const redeem = await ready(site, tokenOf(await issue(site, admin, other.userId, 'reset-mfa')));
      await site.sql('UPDATE sessions SET revoked_at = NULL WHERE user_id = $1', [other.userId]);
      const version = await versionOf(site, other.userId);
      const acts = { redeem, change: () => change(site, admin, other.userId, version) };
      const hold = first === 'redeem' ? { text: 'SELECT 1 FROM user_invites WHERE user_id = $1 FOR UPDATE', values: [other.userId] } : sessionsOf(other.userId);
      const answers = await inTurn(site, hold, first === 'redeem' ? [acts.redeem, acts.change] : [acts.change, acts.redeem]);

      const [redeemed, changed] = first === 'redeem' ? answers : [answers[1], answers[0]];
      const dead = first === 'change' && name === 'disable';
      expect([redeemed?.statusCode, changed?.statusCode], first).toEqual([dead ? 404 : 204, 200]);
      expect(await account(site, other.userId), first).toEqual([after[name]]);
      expect(await openLinks(site), first).toEqual([]);
      const written = name === 'disable' ? 'user.disable' : 'user.role.changed';
      expect(await raced(site, []), first).toEqual(dead ? [written] : first === 'redeem' ? ['user.authenticator_reset.redeem', written] : [written, 'user.authenticator_reset.redeem']);
    }
  });

  it.each(changes)('is redeemed beside the %s of the Administrator who issued it, in either order', async (name, change) => {
    for (const first of ['redeem', 'change'] as const) {
      const { site, admin, other } = await two();
      // the link is for a third person, so that issuing it leaves the one who changes the issuer signed in
      const third = await site.signIn(site.people.nogroup);
      const redeem = await ready(site, tokenOf(await issue(site, admin, third.userId, 'reset-mfa')));
      const version = await versionOf(site, admin.userId);
      const acts = { redeem, change: () => change(site, other, admin.userId, version) };
      // both come to the link, and are served in the order they came
      const answers = await inTurn(site, { text: 'SELECT 1 FROM user_invites WHERE user_id = $1 FOR UPDATE', values: [third.userId] }, first === 'redeem' ? [acts.redeem, acts.change] : [acts.change, acts.redeem]);

      const [redeemed, changed] = first === 'redeem' ? answers : [answers[1], answers[0]];
      expect([redeemed?.statusCode, changed?.statusCode], first).toEqual([first === 'redeem' ? 204 : 404, 200]);
      expect(await account(site, admin.userId), first).toEqual([after[name]]);
      expect(await openLinks(site), first).toEqual([]);
      const written = name === 'disable' ? 'user.disable' : 'user.role.changed';
      expect(await raced(site, []), first).toEqual(first === 'redeem' ? ['user.authenticator_reset.redeem', written] : [written, 'user.recovery_link.revoke']);
    }
  });
});

describe('the recovery links a person issued, when they stop being an Administrator', () => {
  const ways = [
    ['demoted on the page', (site: Installation, by: Session, id: string, version: number) => site.call(by, { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role: 'viewer', expectedVersion: version } }), 'user.role.changed'],
    ['disabled on the page', (site: Installation, by: Session, id: string, version: number) => site.call(by, { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: version } }), 'user.disable'],
  ] as const;
  const revoked = (site: Installation) => site.sql("SELECT actor_id, actor_role, resource_type, resource_ref FROM audit_events WHERE action = 'user.recovery_link.revoke' ORDER BY resource_ref");
  const linkIds = async (site: Installation) => (await site.sql("SELECT id::text AS id FROM user_invites WHERE purpose <> 'invite' ORDER BY 1")).map((row) => row['id']);
  const versionOf = async (site: Installation, id: string): Promise<number> => Number((await site.sql('SELECT account_version AS version FROM users WHERE id = $1', [id]))[0]?.['version']);
  /** `admin` has issued one password-reset link for `other`, and `other`, an Administrator too, signs in again to change them. */
  const issued = async () => {
    const world = await started();
    const { site, admin, other } = world;
    const token = tokenOf(await issue(site, admin, other.userId));
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    await site.sql('UPDATE sessions SET revoked_at = NULL WHERE user_id = $1', [other.userId]);
    return { ...world, token };
  };
  const counted = async (site: Installation, by: Session, id: string) => ((await site.call(by, { method: 'GET', url: `/v1/admin/invites?issuedBy=${id}` })).json() as { openRecoveryLinks?: unknown }).openRecoveryLinks;

  it('are counted for the dialog, each that can still be used', async () => {
    const { site, admin, other } = await issued();
    expect(await counted(site, other, admin.userId)).toEqual({ value: 1, quality: 'exact', scope: 'links' });
    expect(await counted(site, other, other.userId)).toEqual({ value: 0, quality: 'exact', scope: 'links' });
    await site.sql('UPDATE user_invites SET expires_at = clock_timestamp()');
    expect(await counted(site, other, admin.userId)).toMatchObject({ value: 0 });
    const everyones = await site.call(other, { method: 'GET', url: '/v1/admin/invites' });
    expect(everyones.json()).not.toHaveProperty('openRecoveryLinks');
  });

  it.each(ways)('are revoked when they are %s, each with its event, and redeeming one changes nothing', async (_name, change) => {
    const { site, admin, other, token } = await issued();
    const third = await site.signIn(site.people.nogroup);
    await site.sql('UPDATE sessions SET revoked_at = NULL WHERE user_id = $1', [admin.userId]);
    expect((await issue(site, admin, third.userId)).statusCode).toBe(200);
    const links = await linkIds(site);

    expect((await change(site, other, admin.userId, await versionOf(site, admin.userId))).statusCode).toBe(200);

    expect(await openLinks(site)).toEqual([]);
    expect(links).toHaveLength(2);
    expect(await revoked(site)).toEqual(links.map((id) => ({ actor_id: other.userId, actor_role: 'administrator', resource_type: 'user_invite', resource_ref: id })));
    expect(await opened(site, token)).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it.each(ways)('stay, with the role and status, when they are %s and the event cannot be stored', async (_name, change) => {
    const { site, admin, other, token } = await issued();
    await refusing(site, 'user.recovery_link.revoke');
    const person = () => site.sql('SELECT role, status FROM users WHERE id = $1', [admin.userId]);
    const before = [await state(site), await person()];

    expect(failure(await change(site, other, admin.userId, await versionOf(site, admin.userId)))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);

    expect([await state(site), await person()]).toEqual(before);
    expect(await opened(site, token)).toMatchObject({ purpose: 'password_reset' });
  });

  it('are revoked when the host disables them, and stay when that event cannot be stored', async () => {
    const { site, admin, token } = await issued();
    const [row] = await site.sql('SELECT login_name FROM users WHERE id = $1', [admin.userId]);
    await refusing(site, 'user.recovery_link.revoke');
    expect((await site.command('disable', String(row?.['login_name']))).code).toBe(1);
    expect(await opened(site, token)).toMatchObject({ purpose: 'password_reset' });
    await site.sql('DROP TRIGGER refuse_events ON audit_events');

    const run = await site.command('disable', String(row?.['login_name']));

    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(await revoked(site)).toMatchObject((await linkIds(site)).map((id) => ({ actor_role: 'system', resource_type: 'user_invite', resource_ref: id })));
    expect(await opened(site, token)).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  const onHost = ['disabled on the host', async (site: Installation, _by: Session, id: string) => {
    const [row] = await site.sql('SELECT login_name FROM users WHERE id = $1', [id]);
    return { statusCode: (await site.command('disable', String(row?.['login_name']))).code === 0 ? 200 : 500 };
  }, 'user.disable'] as const;

  it.each([...ways, onHost])('include one being issued while they are %s, in either order', async (_name, change) => {
    for (const first of ['issue', 'change'] as const) {
      const { site, admin, other } = await issued();
      // issuing ends the sessions of the person the link is for, so that is a third person
      const third = await site.signIn(site.people.nogroup);
      await site.sql('UPDATE sessions SET revoked_at = NULL WHERE user_id = $1', [admin.userId]);
      const version = await versionOf(site, admin.userId);
      const acts = { issue: () => issue(site, admin, third.userId), change: () => change(site, other, admin.userId, version) };
      // held at what the first one takes after the Administrator's row, so that it has that row while the second waits for it
      const hold = first === 'issue' ? { text: 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', values: [third.userId] } : { text: 'SELECT 1 FROM user_invites WHERE created_by = $1 FOR UPDATE', values: [admin.userId] };
      const answers = await inTurn<{ statusCode: number; json?: () => unknown }>(site, hold, first === 'issue' ? [acts.issue, acts.change] : [acts.change, acts.issue]);

      const [issuing, changing] = first === 'issue' ? answers : [answers[1], answers[0]];
      expect(changing?.statusCode, first).toBe(200);
      if (first === 'issue') expect(issuing?.statusCode, first).toBe(200);
      else expect(issuing?.json && failure({ statusCode: issuing.statusCode, json: issuing.json }), first).toEqual([401, 'UNAUTHENTICATED', undefined]);
      expect(await openLinks(site), first).toEqual([]);
      // the link of before, and the one issued just before the change
      expect(await revoked(site), first).toHaveLength(first === 'issue' ? 2 : 1);
    }
  });
});
