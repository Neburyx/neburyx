import { adminUsersResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { held } from '../testing/held-row.js';
import { useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const url = (id: string): string => `/v1/admin/users/${id}/role`;

async function started(mode: Mode = 'user_based', extra: { readonly breakGlass?: boolean } = {}) {
  const site = await install(mode, extra);
  const admin = await site.signIn(site.people.first);
  const other = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
  await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [other.userId]);
  return { site, admin, other };
}

const account = async (site: Installation, id: string) => (await site.sql('SELECT role, status, account_version AS version FROM users WHERE id = $1', [id]))[0] as { role: string; status: string; version: number };
const save = (site: Installation, session: Session, id: string, role: string, expectedVersion: number) => site.call(session, { method: 'PUT', url: url(id), payload: { role, expectedVersion } });
const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
const events = (site: Installation) => site.sql("SELECT actor_id, actor_role, result, resource_type, resource_ref, detail FROM audit_events WHERE action = 'user.role.changed' ORDER BY at, id");
const statusOfMe = async (site: Installation, session: Session): Promise<number> => (await site.call(session, { method: 'GET', url: '/v1/me' })).statusCode;

describe('the role of one local account', () => {
  it('is changed at its version, with one event, and ends the person’s sessions', async () => {
    const { site, admin, other } = await started();
    const before = await account(site, other.userId);

    const answer = await save(site, admin, other.userId, 'viewer', before.version);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.json()).toEqual({ version: before.version + 1 });
    expect(await account(site, other.userId)).toEqual({ role: 'viewer', status: 'active', version: before.version + 1 });
    expect(await events(site)).toEqual([{ actor_id: admin.userId, actor_role: 'administrator', result: 'success', resource_type: 'user', resource_ref: other.userId, detail: { roleChange: { from: 'investigator', to: 'viewer' } } }]);
    expect(await statusOfMe(site, other)).toBe(401);
    expect(await statusOfMe(site, admin)).toBe(200);
    const listed = adminUsersResponseSchema.parse((await site.call(admin, { method: 'GET', url: '/v1/admin/users' })).json());
    expect(listed.items.find(({ id }) => id === other.userId)?.version).toBe(before.version + 1);
  });

  it('changes nothing, writes nothing and ends no session when the person already has the role', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    const answer = await save(site, admin, other.userId, 'investigator', version);
    expect([answer.statusCode, answer.json()]).toEqual([200, { version }]);
    expect(await events(site)).toEqual([]);
    expect(await statusOfMe(site, other)).toBe(200);
    const own = await account(site, admin.userId);
    expect((await save(site, admin, admin.userId, 'administrator', own.version)).statusCode).toBe(200);
    expect(await statusOfMe(site, admin)).toBe(200);
  });

  it('refuses a change made against an older version, raised also by a change that did not come from here', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
    await site.sql("UPDATE users SET status = 'active' WHERE id = $1", [other.userId]);
    expect((await account(site, other.userId)).version).toBe(version + 2);
    await site.sql('UPDATE users SET role = role, status = status, display_name = display_name WHERE id = $1', [other.userId]);
    expect((await account(site, other.userId)).version).toBe(version + 2);
    expect(failure(await save(site, admin, other.userId, 'viewer', version))).toEqual([409, 'CONFLICT', 'stale-version']);
    expect((await account(site, other.userId)).role).toBe('investigator');
    expect(await events(site)).toEqual([]);
  });

  it('keeps the last active Administrator, beside whom no leftover emergency or provider account counts', async () => {
    const { site, admin } = await started();
    await site.sql("UPDATE users SET role = 'viewer' WHERE id <> $1 AND issuer = 'local' AND subject <> 'local'", [admin.userId]);
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES (gen_random_uuid(), 'https://provider.invalid', 'kept', 'Kept', 'administrator', 'active')");
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status, break_glass) VALUES (gen_random_uuid(), 'local', 'emergency', 'Emergency', 'administrator', 'active', true)");
    await site.sql("UPDATE users SET role = 'administrator', status = 'active' WHERE issuer = 'local' AND subject = 'local'");
    const { version } = await account(site, admin.userId);
    expect(failure(await save(site, admin, admin.userId, 'viewer', version))).toEqual([409, 'CONFLICT', 'last-administrator']);
    expect(await account(site, admin.userId)).toMatchObject({ role: 'administrator', version });
    expect(await events(site)).toEqual([]);
    expect(await statusOfMe(site, admin)).toBe(200);
  });

  it('lets an Administrator give up the role while another one remains, answers that it is done and signs them out', async () => {
    const { site, admin, other } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    const { version } = await account(site, admin.userId);
    const answer = await save(site, admin, admin.userId.toUpperCase(), 'investigator', version);
    expect([answer.statusCode, answer.json()]).toEqual([200, { version: version + 1 }]);
    expect(await statusOfMe(site, admin)).toBe(401);
    expect(await events(site)).toHaveLength(1);
  });

  it('refuses everyone but an Administrator, an account this mode does not list, a disabled one, a body it does not take and a request without proof', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status, break_glass) VALUES ('0192f000-0000-7000-8000-0000000000e1', 'local', 'emergency', 'Emergency', 'administrator', 'active', true)");
    const [seeded] = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
    for (const id of ['0192f000-0000-7000-8000-0000000000ff', '0192f000-0000-7000-8000-0000000000e1', String(seeded?.['id']), 'not-an-id']) {
      expect(failure(await save(site, admin, id, 'viewer', 1)), id).toEqual([404, 'NOT_FOUND', undefined]);
    }
    for (const payload of [{ role: 'superuser', expectedVersion: version }, { role: 'viewer' }, { role: 'viewer', expectedVersion: 0 }, { role: 'viewer', expectedVersion: version, more: true }]) {
      expect(failure(await site.call(admin, { method: 'PUT', url: url(other.userId), payload })), JSON.stringify(payload)).toEqual([400, 'INVALID_REQUEST', undefined]);
    }
    expect((await save(site, other, admin.userId, 'viewer', 1)).statusCode).toBe(403);
    expect((await save(site, { ...admin, proof: 'wrong' }, other.userId, 'viewer', version)).statusCode).toBeGreaterThanOrEqual(401);
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
    expect(failure(await save(site, admin, other.userId, 'viewer', version + 1))).toEqual([409, 'CONFLICT', 'account-disabled']);
    expect((await account(site, other.userId)).role).toBe('investigator');
    expect(await events(site)).toEqual([]);
  });

  it('is not there under single sign-on, where a sign-in that gives the same role raises no version', async () => {
    const { site, admin, other } = await started('sso');
    const before = await account(site, other.userId);
    await site.signIn(site.people.second);
    const signedIn = await account(site, other.userId);
    await site.signIn(site.people.second);
    expect(await account(site, other.userId)).toEqual(signedIn);
    expect(signedIn.version).toBeGreaterThanOrEqual(before.version);
    expect(failure(await save(site, admin, other.userId, 'viewer', signedIn.version))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(await account(site, other.userId)).toEqual(signedIn);
  });

  it('looks at the caller again under the lock, and changes nothing for one demoted while the change waited', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    const [answer] = await held(site, admin.userId, 1, () => [save(site, admin, other.userId, 'viewer', version)], "UPDATE users SET role = 'viewer' WHERE id = $1");
    expect(answer && failure(answer)).toEqual([409, 'CONFLICT', 'read-access-changed']);
    expect(await account(site, other.userId)).toMatchObject({ role: 'investigator', version });
    expect(await events(site)).toEqual([]);
  });

  it('changes nothing and ends no session when the event cannot be stored', async () => {
    const { site, admin, other } = await started();
    const { version } = await account(site, other.userId);
    await site.sql("CREATE FUNCTION refuse_role_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'user.role.changed' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$");
    await site.sql('CREATE TRIGGER refuse_role_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_role_events()');
    expect(failure(await save(site, admin, other.userId, 'viewer', version))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await account(site, other.userId)).toMatchObject({ role: 'investigator', version });
    expect(await statusOfMe(site, other)).toBe(200);
  });
});
