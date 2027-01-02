import { totpStepAt } from '@neburyx/ee-auth/testing';
import { adminInviteCreatedSchema, adminInvitesResponseSchema, adminUsersResponseSchema, openedInviteSchema } from '@neburyx/contracts';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { useInstallations, type Installation, type Session } from '../testing/installation.js';
import { codeAt, codeOf, PASSWORD } from '../testing/sign-in-rig.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const URL_OF_INVITES = '/v1/admin/users';
const person = (signInName: string, more: Readonly<Record<string, unknown>> = {}) => ({ name: 'Morgan Example', email: 'morgan.example@example.com', signInName, role: 'investigator', ...more });
const invite = (site: Installation, session: Session, payload: object) => site.call(session, { method: 'POST', url: URL_OF_INVITES, payload });

async function started() {
  const site = await install('user_based');
  const admin = await site.signIn(site.people.first);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
  return { site, admin };
}

/** A second Administrator, so that the first is not the last one and can be disabled. */
async function another(site: Installation) {
  const other = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
  return other;
}

const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
const invites = (site: Installation) => site.sql("SELECT id, created_by, revoked_at, used_at, extract(epoch FROM expires_at - created_at)::int AS lasts FROM user_invites WHERE purpose = 'invite' AND created_by <> '00000000-0000-4000-8000-000000000000' ORDER BY created_at, id");
const events = (site: Installation, action: string) => site.sql('SELECT actor_id, actor_role, resource_ref, detail FROM audit_events WHERE action = $1 AND actor_id IN (SELECT id FROM users) ORDER BY resource_ref', [action]);
const tokenOf = (link: string): string => link.slice(link.indexOf('#t=') + 3);
const redeem = async (site: Installation, token: string) => (await site.browser()).post('/v1/auth/local/links/redeem', { token });
const refuseEvents = async (site: Installation, action: string) => {
  await site.sql(`CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'refused by the test'; END IF; RETURN NEW; END $$`);
  await site.sql('CREATE TRIGGER test_refuse BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION test_refuse()');
};
/** Makes `change` to the caller's row, starts `act`, which waits on that row, and commits the change. */
async function whileChanging<Answer>(site: Installation, userId: string, change: string, act: () => Promise<Answer>): Promise<Answer> {
  const holder = new pg.Client({ connectionString: site.database.ownerUrl });
  const watcher = new pg.Client({ connectionString: site.database.adminUrl });
  await Promise.all([holder.connect(), watcher.connect()]);
  try {
    await holder.query('BEGIN');
    await holder.query(change, [userId]);
    const pending = act();
    await expect.poll(async () => (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount, { timeout: 10_000 }).toBe(1);
    await holder.query('COMMIT');
    return await pending;
  } finally {
    await Promise.all([holder.end(), watcher.end()]);
  }
}

describe('an invite made in the console', () => {
  it('answers its link once, stores one invite for 24 hours with one event and logs none of the answer', async () => {
    const { site, admin } = await started();
    const answer = await invite(site, admin, person('Morgan.Example'));
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    const created = adminInviteCreatedSchema.parse(answer.json());
    expect(created.link).toMatch(/\/invite#t=[A-Za-z0-9_-]{43}$/);
    expect(Math.abs(Date.parse(created.expiresAt) - Date.now() - 86_400_000)).toBeLessThan(60_000);
    expect(await invites(site)).toEqual([{ id: created.id, created_by: admin.userId, revoked_at: null, used_at: null, lasts: 86_400 }]);
    const written = await events(site, 'user.invite');
    expect(written).toEqual([expect.objectContaining({ actor_id: admin.userId, actor_role: 'administrator', resource_ref: created.id })]);
    for (const secret of [tokenOf(created.link), created.link, 'morgan.example', 'Morgan Example']) {
      expect(JSON.stringify(written).toLowerCase()).not.toContain(secret.toLowerCase());
    }
    expect(await site.tables()).not.toContain(tokenOf(created.link));
    expect(site.logged()).not.toContain(tokenOf(created.link));
    expect(site.logged()).not.toContain('morgan.example@example.com');

    const opened = await redeem(site, tokenOf(created.link));
    expect(opened.statusCode, opened.body).toBe(200);
    expect(openedInviteSchema.parse(opened.json()).issuer).toMatchObject({ role: 'administrator' });
    await site.sql("UPDATE user_invites SET expires_at = now() - interval '1 second' WHERE id = $1", [created.id]);
    expect(failure(await redeem(site, tokenOf(created.link)))).toEqual([404, 'NOT_FOUND', undefined]);
  });

  it('makes the account it invited, once, and that account signs in', async () => {
    const { site, admin } = await started();
    const created = adminInviteCreatedSchema.parse((await invite(site, admin, person('morgan.example', { role: 'viewer' }))).json());
    const token = tokenOf(created.link);
    const invited = await site.browser();
    const opened = openedInviteSchema.parse((await invited.post('/v1/auth/local/links/redeem', { token })).json());
    const key = opened.authenticator.key;
    const finishing = { token, password: PASSWORD, code: codeOf(key), ticket: opened.ticket };

    const finished = await invited.post('/v1/auth/local/links/redeem', finishing);

    expect(finished.statusCode, finished.body).toBe(204);
    const accounts = () => site.sql("SELECT id, display_name, role, status FROM users WHERE login_name = 'morgan.example'");
    const [account, ...others] = await accounts();
    expect([account, others]).toEqual([expect.objectContaining({ display_name: 'Morgan Example', role: 'viewer', status: 'active' }), []]);
    expect(await invites(site)).toEqual([expect.objectContaining({ used_at: expect.any(Date), revoked_at: null })]);

    for (const again of [{ token }, finishing]) expect(failure(await (await site.browser()).post('/v1/auth/local/links/redeem', again))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(await accounts()).toHaveLength(1);

    const browser = await site.browser();
    // the next step, because finishing the invite used the code of this one
    const signedIn = await browser.mfa(await browser.login('morgan.example', PASSWORD), codeAt(key, totpStepAt(new Date()) + 1));
    expect(signedIn.statusCode, signedIn.body).toBe(204);
  });

  it('is refused for a name in use or already invited, and for a bad field, storing nothing', async () => {
    const { site, admin } = await started();
    const both = await Promise.all([invite(site, admin, person('morgan.example')), invite(site, admin, person('MORGAN.example'))]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect(both.filter(({ statusCode }) => statusCode === 409).map(failure)).toEqual([[409, 'CONFLICT', 'invite-open']]);
    expect(failure(await invite(site, admin, person(site.people.first)))).toEqual([409, 'CONFLICT', 'sign-in-name-in-use']);
    for (const bad of [person('mo'), person('has space'), person('fine.name', { email: 'not-an-address' }), person('fine.name', { name: '  ' }), person('fine.name', { role: 'root' }), person('fine.name', { extra: true })]) {
      expect(failure(await invite(site, admin, bad))).toEqual([400, 'INVALID_REQUEST', undefined]);
    }
    expect(await invites(site)).toHaveLength(1);
    expect(await events(site, 'user.invite')).toHaveLength(1);
  });

  it('stores nothing and gives no link when its event cannot be written', async () => {
    const { site, admin } = await started();
    await refuseEvents(site, 'user.invite');
    const answer = await invite(site, admin, person('morgan.example'));
    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(answer.body).not.toContain('#t=');
    expect(await invites(site)).toEqual([]);
  });

  it.each([
    ['disabled', "UPDATE users SET status = 'disabled' WHERE id = $1"],
    ['demoted', "UPDATE users SET role = 'investigator' WHERE id = $1"],
    // the untouched role keeps the person's row locked, which is what the request waits on
    ['signed out', 'WITH ended AS (UPDATE sessions SET revoked_at = now() WHERE user_id = $1) UPDATE users SET role = role WHERE id = $1'],
  ])('stores nothing when the caller is %s while the request runs', async (how, change) => {
    const { site, admin } = await started();
    const answer = await whileChanging(site, admin.userId, change, () => invite(site, admin, person('morgan.example')));
    expect(answer.statusCode, answer.body).toBe(how === 'signed out' ? 401 : 403);
    expect(await invites(site)).toEqual([]);
    expect(await events(site, 'user.invite')).toEqual([]);
  });

  it('is for a signed-in Administrator of a user-based deployment alone', async () => {
    const { site, admin } = await started();
    for (const role of ['investigator', 'viewer']) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [admin.userId, role]);
      expect((await invite(site, admin, person('morgan.example'))).statusCode).toBe(403);
    }
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    expect((await invite(site, { ...admin, proof: 'wrong' }, person('morgan.example'))).statusCode).toBe(403);
    expect((await site.call(undefined, { method: 'POST', url: URL_OF_INVITES, payload: person('morgan.example') })).statusCode).toBeGreaterThanOrEqual(401);
    expect(await invites(site)).toEqual([]);

    const sso = await install('sso');
    const other = await sso.signIn(sso.people.first);
    await sso.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    expect(failure(await invite(sso, other, person('morgan.example')))).toEqual([404, 'NOT_FOUND', undefined]);
  });

  it('is revoked, with one event for each, when its issuer is disabled by the host command', async () => {
    const { site, admin } = await started();
    await another(site);
    const first = adminInviteCreatedSchema.parse((await invite(site, admin, person('morgan.example'))).json());
    const second = adminInviteCreatedSchema.parse((await invite(site, admin, person('riley.example'))).json());
    await site.sql("UPDATE user_invites SET expires_at = now() - interval '1 second' WHERE id = $1", [second.id]);
    expect(await site.command('disable', site.people.first)).toMatchObject({ code: 0, stderr: '' });
    expect((await invites(site)).map((row) => [row['id'], row['revoked_at'] !== null])).toEqual([[first.id, true], [second.id, false]]);
    expect((await site.sql("SELECT resource_ref FROM audit_events WHERE action = 'user.invite.revoke'")).map((row) => row['resource_ref'])).toEqual([first.id]);
    expect(failure(await redeem(site, tokenOf(first.link)))).toEqual([404, 'NOT_FOUND', undefined]);
  });

  it('keeps its issuer active when the revocation cannot be recorded, and is not made by one being disabled', async () => {
    const { site, admin } = await started();
    await another(site);
    await invite(site, admin, person('morgan.example'));
    await refuseEvents(site, 'user.invite.revoke');
    expect((await site.command('disable', site.people.first)).code).not.toBe(0);
    expect(await site.sql('SELECT status FROM users WHERE id = $1', [admin.userId])).toEqual([{ status: 'active' }]);
    expect((await invites(site))[0]?.['revoked_at']).toBeNull();
    await site.sql('DROP TRIGGER test_refuse ON audit_events');

    await Promise.all([invite(site, admin, person('riley.example')), site.command('disable', site.people.first)]);
    expect(await site.sql('SELECT status FROM users WHERE id = $1', [admin.userId])).toEqual([{ status: 'disabled' }]);
    expect((await invites(site)).filter((row) => row['revoked_at'] === null)).toEqual([]);
  });
});

const listed = (site: Installation, session: Session | undefined, cursor?: string) => site.call(session, { method: 'GET', url: cursor === undefined ? '/v1/admin/invites' : `/v1/admin/invites?cursor=${encodeURIComponent(cursor)}` });
const pageOf = async (site: Installation, session: Session, cursor?: string) => {
  const answer = await listed(site, session, cursor);
  expect(answer.statusCode, answer.body).toBe(200);
  expect(answer.headers['cache-control']).toBe('no-store');
  return adminInvitesResponseSchema.parse(answer.json());
};
const age = (site: Installation, id: string, change: string) => site.sql(`UPDATE user_invites SET ${change} WHERE id = $1`, [id]);

describe('the list of invites', () => {
  it('shows open, used and expired invites newest first, counts the open ones and leaves out those taken back', async () => {
    const { site, admin } = await started();
    const made = [];
    for (const name of ['open.one', 'used.one', 'late.one', 'taken.back', 'old.one']) made.push(adminInviteCreatedSchema.parse((await invite(site, admin, person(name, { email: `${name}@example.com` }))).json()));
    const [open, used, late, takenBack, old] = made.map(({ id }) => id) as [string, string, string, string, string];
    await age(site, used, 'used_at = now()');
    await age(site, late, "expires_at = now() - interval '1 minute'");
    await age(site, takenBack, 'revoked_at = now()');
    await age(site, old, "created_at = now() - interval '31 days', expires_at = now() - interval '30 days'");

    const answer = await listed(site, admin);
    const page = adminInvitesResponseSchema.parse(answer.json());
    const mine = page.items.filter((row) => row.issuer.kind === 'person');
    expect(mine.map((row) => [row.id, row.expired, row.usedAt !== null])).toEqual([[late, true, false], [used, false, true], [open, false, false]]);
    // the people of this installation were invited by the host command
    expect(page.items.filter((row) => row.issuer.kind === 'host').length).toBeGreaterThan(0);
    expect(page.items.map((row) => row.id)).not.toContain(takenBack);
    expect(page.items.map((row) => row.id)).not.toContain(old);
    const [counted] = await site.sql("SELECT count(*)::int AS open FROM user_invites WHERE purpose = 'invite' AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()");
    expect(page.open.value).toBe(counted?.['open']);
    expect(page.olderNotShown).toBe(true);
    for (const created of made) expect(answer.body).not.toContain(tokenOf(created.link));
    expect(answer.body).not.toMatch(/#t=|hash|token/i);
    const users = adminUsersResponseSchema.parse((await site.call(admin, { method: 'GET', url: URL_OF_INVITES })).json());
    expect(users.openInvites).toBe(page.open.value);
    expect(await events(site, 'user.invite.list')).toEqual([expect.objectContaining({ actor_id: admin.userId, actor_role: 'administrator' })]);
  });

  it('pages with a cursor of this person and their access', async () => {
    const { site, admin } = await started();
    for (let index = 0; index < 27; index += 1) await invite(site, admin, person(`page.${index}`));
    const first = await pageOf(site, admin);
    expect(first.items).toHaveLength(25);
    const second = await pageOf(site, admin, first.nextCursor ?? '');
    expect(second.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items].map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    // the invites of the people of this installation are used and stand after these
    expect([...first.items, ...second.items].filter((row) => row.issuer.kind === 'person')).toHaveLength(27);
    expect(first.open.value).toBe(27);
    const other = await another(site);
    expect(failure(await listed(site, other, first.nextCursor ?? ''))).toEqual([409, 'CURSOR_INVALIDATED', undefined]);
    expect(failure(await listed(site, admin, 'not-a-cursor'))[1]).toBe('CURSOR_INVALIDATED');
  });

  it('releases nothing when its event cannot be written', async () => {
    const { site, admin } = await started();
    await invite(site, admin, person('morgan.example'));
    await refuseEvents(site, 'user.invite.list');
    const answer = await listed(site, admin);
    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(answer.body).not.toContain('morgan');
  });

  it('is for a signed-in Administrator of a user-based deployment alone', async () => {
    const { site, admin } = await started();
    for (const role of ['investigator', 'viewer']) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [admin.userId, role]);
      expect((await listed(site, admin)).statusCode).toBe(403);
    }
    expect((await listed(site, undefined)).statusCode).toBeGreaterThanOrEqual(401);
    const sso = await install('sso');
    const other = await sso.signIn(sso.people.first);
    await sso.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    expect(failure(await listed(sso, other))).toEqual([404, 'NOT_FOUND', undefined]);
  });
});

const revoke = (site: Installation, session: Session | undefined, id: string) => site.call(session, { method: 'DELETE', url: `/v1/admin/invites/${id}` });
const made = async (site: Installation, session: Session, name: string) => adminInviteCreatedSchema.parse((await invite(site, session, person(name))).json());
const revocations = async (site: Installation) => (await site.sql("SELECT actor_id, resource_ref FROM audit_events WHERE action = 'user.invite.revoke'"));

describe('revoking an invite', () => {
  it('ends the link with one event, and leaves a used, expired or unknown one as it is', async () => {
    const { site, admin } = await started();
    const open = await made(site, admin, 'open.one');
    const answer = await revoke(site, admin, open.id);
    expect(answer.statusCode, answer.body).toBe(204);
    expect(failure(await redeem(site, tokenOf(open.link)))).toEqual([404, 'NOT_FOUND', undefined]);
    expect((await pageOf(site, admin)).items.map((row) => row.id)).not.toContain(open.id);
    expect(await revocations(site)).toEqual([{ actor_id: admin.userId, resource_ref: open.id }]);

    expect(failure(await revoke(site, admin, open.id))).toEqual([409, 'CONFLICT', 'invite-closed']);
    const late = await made(site, admin, 'late.one');
    await age(site, late.id, "expires_at = now() - interval '1 second'");
    expect(failure(await revoke(site, admin, late.id))).toEqual([409, 'CONFLICT', 'invite-closed']);
    const used = await made(site, admin, 'used.one');
    await age(site, used.id, 'used_at = now()');
    expect(failure(await revoke(site, admin, used.id))).toEqual([409, 'CONFLICT', 'invite-used']);
    const [recovery] = await site.sql("INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'password_reset', $1, sha256('x'), $1, now(), now() + interval '1 hour') RETURNING id", [admin.userId]);
    for (const id of [String(recovery?.['id']), '0192f000-0000-7000-8000-00000000ffff', 'nonsense']) expect(failure(await revoke(site, admin, id))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(await revocations(site)).toHaveLength(1);
    expect((await site.sql('SELECT revoked_at FROM user_invites WHERE id = ANY($1::uuid[])', [[late.id, used.id, recovery?.['id']]])).map((row) => row['revoked_at'])).toEqual([null, null, null]);
  });

  it('keeps an invite open when its revocation cannot be written', async () => {
    const { site, admin } = await started();
    const open = await made(site, admin, 'morgan.example');
    await refuseEvents(site, 'user.invite.revoke');
    expect(failure(await revoke(site, admin, open.id))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect((await redeem(site, tokenOf(open.link))).statusCode).toBe(200);
  });

  it('loses to a link accepted first, and writes one event when the issuer is disabled at the same time', async () => {
    const { site, admin } = await started();
    await another(site);
    const first = await made(site, admin, 'morgan.example');
    const lost = await whileChanging(site, first.id, 'UPDATE user_invites SET used_at = now() WHERE id = $1', () => revoke(site, admin, first.id));
    expect(failure(lost)).toEqual([409, 'CONFLICT', 'invite-used']);

    const second = await made(site, admin, 'riley.example');
    const [answer] = await Promise.all([revoke(site, admin, second.id), site.command('disable', site.people.first)]);
    expect([204, 401, 403]).toContain(answer.statusCode);
    expect(await revocations(site)).toEqual([expect.objectContaining({ resource_ref: second.id })]);
  });

  it.each([
    ['disabled', "UPDATE users SET status = 'disabled' WHERE id = $1"],
    ['demoted', "UPDATE users SET role = 'investigator' WHERE id = $1"],
    // the untouched role keeps the person's row locked, which is what the request waits on
    ['signed out', 'WITH ended AS (UPDATE sessions SET revoked_at = now() WHERE user_id = $1) UPDATE users SET role = role WHERE id = $1'],
  ])('changes nothing when the caller is %s while the request runs', async (how, change) => {
    const { site, admin } = await started();
    const open = await made(site, admin, 'morgan.example');
    const answer = await whileChanging(site, admin.userId, change, () => revoke(site, admin, open.id));
    expect(answer.statusCode, answer.body).toBe(how === 'signed out' ? 401 : 403);
    expect(await revocations(site)).toEqual([]);
  });

  it('is for a signed-in Administrator alone', async () => {
    const { site, admin } = await started();
    const open = await made(site, admin, 'morgan.example');
    expect((await revoke(site, { ...admin, proof: 'wrong' }, open.id)).statusCode).toBe(403);
    expect((await revoke(site, undefined, open.id)).statusCode).toBeGreaterThanOrEqual(401);
    for (const role of ['investigator', 'viewer']) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [admin.userId, role]);
      expect((await revoke(site, admin, open.id)).statusCode).toBe(403);
    }
    expect(await revocations(site)).toEqual([]);
  });
});
