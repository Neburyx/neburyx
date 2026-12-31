import { describe, expect, it } from 'vitest';
import { held } from '../testing/held-row.js';
import { useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

type Verb = 'disable' | 'enable';

async function started(mode: Mode = 'user_based') {
  const site = await install(mode);
  const admin = await site.signIn(site.people.first);
  const other = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
  await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [other.userId]);
  return { site, admin, other };
}

const account = async (site: Installation, id: string) => (await site.sql('SELECT role, status, account_version AS version FROM users WHERE id = $1', [id]))[0] as { role: string; status: string; version: number };
const send = (site: Installation, session: Session, verb: Verb, id: string, expectedVersion: number) => site.call(session, { method: 'POST', url: `/v1/admin/users/${id}/${verb}`, payload: { expectedVersion } });
const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
const events = (site: Installation) => site.sql("SELECT action, actor_id, actor_role, resource_ref FROM audit_events WHERE action IN ('user.disable', 'user.enable', 'user.invite.revoke') ORDER BY action, resource_ref");
const statusOfMe = async (site: Installation, session: Session): Promise<number> => (await site.call(session, { method: 'GET', url: '/v1/me' })).statusCode;
const openInvites = async (site: Installation): Promise<readonly string[]> => (await site.sql('SELECT login_name FROM user_invites WHERE used_at IS NULL AND revoked_at IS NULL ORDER BY login_name')).map((row) => String(row['login_name']));
const invite = async (site: Installation, by: Session, signInName: string): Promise<void> => {
  const answer = await site.call(by, { method: 'POST', url: '/v1/admin/users', payload: { name: signInName, email: `${signInName}@example.test`, signInName, role: 'viewer' } });
  expect(answer.statusCode, answer.body).toBe(200);
};
const refusing = async (site: Installation, action: string): Promise<void> => {
  await site.sql(`CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
  await site.sql('CREATE TRIGGER refuse_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_events()');
};

/** An Administrator, and a second one with an invite of their own out and a recovery link waiting. */
async function withWhatTheyIssued() {
  const { site, admin, other } = await started();
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
  await invite(site, other, 'dee.example');
  await site.sql(`INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'password_reset', $1, sha256(gen_random_uuid()::text::bytea), $2, now(), now() + interval '1 day')`, [other.userId, admin.userId]);
  return { site, admin, other };
}

describe('disabling and enabling a local account', () => {
  it('disables at the version, ends what the host command ends and records it under the Administrator', async () => {
    const { site, admin, other } = await withWhatTheyIssued();
    const { version } = await account(site, other.userId);
    const [theirs] = await site.sql("SELECT id FROM user_invites WHERE login_name = 'dee.example'");

    const answer = await send(site, admin, 'disable', other.userId, version);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.json()).toEqual({ version: version + 1 });
    expect(await account(site, other.userId)).toEqual({ role: 'administrator', status: 'disabled', version: version + 1 });
    expect(await statusOfMe(site, other)).toBe(401);
    expect(await openInvites(site)).toEqual([]);
    expect(await events(site)).toEqual([
      { action: 'user.disable', actor_id: admin.userId, actor_role: 'administrator', resource_ref: other.userId },
      { action: 'user.invite.revoke', actor_id: admin.userId, actor_role: 'administrator', resource_ref: String(theirs?.['id']) },
    ]);
    expect(await site.sql("SELECT count(*)::int AS open FROM user_invites WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL", [other.userId])).toEqual([{ open: 0 }]);
  });

  it('enables with nothing restored: the person signs in afresh with the role they had', async () => {
    const { site, admin, other } = await withWhatTheyIssued();
    const { version } = await account(site, other.userId);
    expect((await send(site, admin, 'disable', other.userId, version)).statusCode).toBe(200);

    const answer = await send(site, admin, 'enable', other.userId, version + 1);
    expect([answer.statusCode, answer.json()]).toEqual([200, { version: version + 2 }]);
    expect(await account(site, other.userId)).toEqual({ role: 'administrator', status: 'active', version: version + 2 });
    expect(await statusOfMe(site, other)).toBe(401);
    expect(await openInvites(site)).toEqual([]);
    // the password step answers with a challenge for the second factor, which it does not for a disabled account
    expect(await (await site.browser()).login(site.people.second)).toBeTruthy();
    expect((await events(site)).filter(({ action }) => action === 'user.enable')).toEqual([{ action: 'user.enable', actor_id: admin.userId, actor_role: 'administrator', resource_ref: other.userId }]);
  });

  it('changes and records nothing when the account is already so', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    expect([(await send(site, admin, 'enable', other.userId, version)).json(), await statusOfMe(site, other)]).toEqual([{ version }, 200]);
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
    expect((await send(site, admin, 'disable', other.userId, version + 1)).json()).toEqual({ version: version + 1 });
    expect(await events(site)).toEqual([]);
  });

  it('refuses to enable a sign-in name that another account or an open invite holds by now', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    expect((await send(site, admin, 'disable', other.userId, version)).statusCode).toBe(200);
    await invite(site, admin, site.people.second);
    expect(failure(await send(site, admin, 'enable', other.userId, version + 1))).toEqual([409, 'CONFLICT', 'invite-open']);
    await site.sql('UPDATE user_invites SET revoked_at = now() WHERE login_name = $1', [site.people.second]);
    await site.sql("INSERT INTO users (id, issuer, subject, login_name, display_name, role, status) VALUES (gen_random_uuid(), 'local', 'again', $1, 'Again', 'viewer', 'active')", [site.people.second]);
    expect(failure(await send(site, admin, 'enable', other.userId, version + 1))).toEqual([409, 'CONFLICT', 'sign-in-name-in-use']);
    expect(await account(site, other.userId)).toMatchObject({ status: 'disabled', version: version + 1 });
    expect((await events(site)).filter(({ action }) => action === 'user.enable')).toEqual([]);
  });

  it('keeps the last active Administrator', async () => {
    const { site, admin } = await started();
    const { version } = await account(site, admin.userId);
    expect(failure(await send(site, admin, 'disable', admin.userId, version))).toEqual([409, 'CONFLICT', 'last-administrator']);
    expect(await account(site, admin.userId)).toMatchObject({ status: 'active', version });
    expect(await statusOfMe(site, admin)).toBe(200);
    expect(await events(site)).toEqual([]);
  });

  it('lets an Administrator disable themself while another one remains, answers that it is done and signs them out', async () => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    const { version } = await account(site, admin.userId);
    const answer = await send(site, admin, 'disable', admin.userId.toUpperCase(), version);
    expect([answer.statusCode, answer.json()]).toEqual([200, { version: version + 1 }]);
    expect(await statusOfMe(site, admin)).toBe(401);
    expect(await events(site)).toHaveLength(1);
  });

  it.each(['disable', 'enable'] as const)('refuses to %s for anyone but an Administrator, an account this mode does not list, an older version and a body it does not take', async (verb) => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status, break_glass) VALUES ('0192f000-0000-7000-8000-0000000000e1', 'local', 'emergency', 'Emergency', 'administrator', 'active', true)");
    const [seeded] = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
    for (const id of ['0192f000-0000-7000-8000-0000000000ff', '0192f000-0000-7000-8000-0000000000e1', String(seeded?.['id']), 'not-an-id']) {
      expect(failure(await send(site, admin, verb, id, 1)), id).toEqual([404, 'NOT_FOUND', undefined]);
    }
    for (const payload of [{}, { expectedVersion: 0 }, { expectedVersion: version, more: true }]) {
      expect(failure(await site.call(admin, { method: 'POST', url: `/v1/admin/users/${other.userId}/${verb}`, payload })), JSON.stringify(payload)).toEqual([400, 'INVALID_REQUEST', undefined]);
    }
    expect(failure(await send(site, admin, verb, other.userId, version + 7))).toEqual([409, 'CONFLICT', 'stale-version']);
    expect((await send(site, other, verb, admin.userId, 1)).statusCode).toBe(403);
    expect((await send(site, { ...admin, proof: 'wrong' }, verb, other.userId, version)).statusCode).toBeGreaterThanOrEqual(401);
    expect(await account(site, other.userId)).toEqual({ role: 'investigator', status: 'active', version });
    expect(await events(site)).toEqual([]);
  });

  it('is not there under single sign-on', async () => {
    const { site, admin, other } = await started('sso');
    const before = await account(site, other.userId);
    for (const verb of ['disable', 'enable'] as const) {
      expect(failure(await send(site, admin, verb, other.userId, before.version)), verb).toEqual([404, 'NOT_FOUND', undefined]);
    }
    expect(await account(site, other.userId)).toEqual(before);
  });

  it('looks at the caller again under the lock, and changes nothing for one demoted while the change waited', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    const [answer] = await held(site, admin.userId, 1, () => [send(site, admin, 'disable', other.userId, version)], "UPDATE users SET role = 'viewer' WHERE id = $1");
    expect(answer && failure(answer)).toEqual([409, 'CONFLICT', 'read-access-changed']);
    expect(await account(site, other.userId)).toMatchObject({ status: 'active', version });
    expect(await events(site)).toEqual([]);
  });

  it.each(['user.disable', 'user.invite.revoke'])('changes nothing and ends no session when %s cannot be stored', async (action) => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    await invite(site, other, 'dee.example');
    const { version } = await account(site, other.userId);
    await refusing(site, action);
    expect(failure(await send(site, admin, 'disable', other.userId, version))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await account(site, other.userId)).toMatchObject({ status: 'active', version });
    expect(await statusOfMe(site, other)).toBe(200);
    expect(await openInvites(site)).toEqual(['dee.example']);
    expect(await events(site)).toEqual([]);
  });

  it('leaves the account disabled when the event cannot be stored', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    expect((await send(site, admin, 'disable', other.userId, version)).statusCode).toBe(200);
    await refusing(site, 'user.enable');
    expect(failure(await send(site, admin, 'enable', other.userId, version + 1))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await account(site, other.userId)).toMatchObject({ status: 'disabled', version: version + 1 });
  });
});

const demote = async (site: Installation, by: Session, id: string, role = 'investigator') => site.call(by, { method: 'PUT', url: `/v1/admin/users/${id}/role`, payload: { role, expectedVersion: (await account(site, id)).version } });
const roleEvents = (site: Installation) => site.sql("SELECT action, actor_id, resource_ref FROM audit_events WHERE action IN ('user.role.changed', 'user.invite.revoke') ORDER BY action, resource_ref");
const issuedBy = async (site: Installation, by: Session, id: string) => {
  const answer = await site.call(by, { method: 'GET', url: `/v1/admin/invites?issuedBy=${id}` });
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json() as { open: { value: number; quality: string }; items: { signInName: string; expired: boolean }[] };
};

describe('an Administrator who loses the role', () => {
  it('has the invites they issued revoked, one event each, and no link of them makes an account', async () => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    const made = await site.call(other, { method: 'POST', url: '/v1/admin/users', payload: { name: 'Dee', email: 'dee@example.test', signInName: 'dee.example', role: 'administrator' } });
    const token = /#t=([A-Za-z0-9_-]{43})$/.exec((made.json() as { link: string }).link)?.[1];
    await invite(site, other, 'eli.example');
    await invite(site, admin, 'fay.example');
    const theirs = (await site.sql('SELECT id FROM user_invites WHERE created_by = $1 ORDER BY id', [other.userId])).map((row) => String(row['id']));

    const answer = await demote(site, admin, other.userId);

    expect(answer.statusCode, answer.body).toBe(200);
    expect(await openInvites(site)).toEqual(['fay.example']);
    expect(await roleEvents(site)).toEqual([...theirs.map((id) => ({ action: 'user.invite.revoke', actor_id: admin.userId, resource_ref: id })), { action: 'user.role.changed', actor_id: admin.userId, resource_ref: other.userId }]);
    const redeemed = await (await site.browser()).post('/v1/auth/local/links/redeem', { token });
    expect(redeemed.statusCode).toBeGreaterThanOrEqual(400);
    expect(await site.sql("SELECT 1 FROM users WHERE login_name = 'dee.example'")).toEqual([]);
  });

  it('keeps the invites of an account that was not an Administrator', async () => {
    const { site, admin, other } = await started();
    await site.sql("INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'invite', 'dee.example', 'Dee', 'viewer', sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 day')", [other.userId]);

    expect((await demote(site, admin, other.userId, 'viewer')).statusCode).toBe(200);

    expect(await openInvites(site)).toEqual(['dee.example']);
  });

  it.each(['user.role.changed', 'user.invite.revoke'])('keeps the role and the invites when %s cannot be stored on a demotion', async (action) => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    await invite(site, other, 'dee.example');
    await refusing(site, action);

    const answer = await demote(site, admin, other.userId);

    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect((await account(site, other.userId)).role).toBe('administrator');
    expect(await openInvites(site)).toEqual(['dee.example']);
    expect(await statusOfMe(site, other)).toBe(200);
  });

  it('is counted, for the dialog, as the open invites that one person issued and no other', async () => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    await invite(site, other, 'dee.example');
    await invite(site, other, 'eli.example');
    await invite(site, other, 'gus.example');
    await invite(site, admin, 'fay.example');
    await site.sql("UPDATE user_invites SET expires_at = created_at + interval '1 microsecond' WHERE login_name = 'eli.example'");
    await site.sql("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE login_name = 'gus.example'");

    const counted = await issuedBy(site, admin, other.userId);

    // the list and the count are of the same invites: the one revoked is in neither, the expired one is listed and not open
    expect(counted.items.map((item) => [item.signInName, item.expired]).sort()).toEqual([['dee.example', false], ['eli.example', true]]);
    expect(counted.open).toMatchObject({ value: counted.items.filter((item) => !item.expired).length, quality: 'exact' });
    expect(counted.open.value).toBe(1);
    await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [other.userId]);
    const asOther = await site.call(other, { method: 'GET', url: `/v1/admin/invites?issuedBy=${admin.userId}` });
    expect(failure(asOther)).toEqual([403, 'ACCESS_DENIED', undefined]);
    expect(asOther.body).not.toContain('fay.example');
    const refused = await site.call(admin, { method: 'GET', url: '/v1/admin/invites?issuedBy=nobody' });
    expect(failure(refused)).toEqual([400, 'INVALID_REQUEST', undefined]);
  });
});
