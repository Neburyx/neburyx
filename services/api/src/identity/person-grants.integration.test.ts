import { adminUserGrantsResponseSchema, adminUsersResponseSchema, type AdminUserGrantsResponse } from '@neburyx/contracts';
import { grantAccess, listGrants, revokeAccess } from '@neburyx/ee-policy/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { maskValue } from '../gate/redact/mask.js';
import { baseSource } from '../testing/mapping.js';
import { MODES, useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const SECOND = baseSource({ id: 'second', uri: 'neo4j+s://second.invalid:7813' });
const url = (id: string): string => `/v1/admin/users/${id}/grants`;

async function started(mode: Mode, extra: { readonly breakGlass?: boolean } = {}) {
  const site = await install(mode, { moreSources: [SECOND], ...extra });
  const admin = await site.signIn(site.people.first);
  const other = await site.signIn(site.people.second);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
  await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [other.userId]);
  return { site, admin, other };
}

async function read(site: Installation, session: Session, id: string): Promise<AdminUserGrantsResponse> {
  const answer = await site.call(session, { method: 'GET', url: url(id) });
  expect(answer.statusCode, answer.body).toBe(200);
  expect(answer.headers['cache-control']).toBe('no-store');
  return adminUserGrantsResponseSchema.parse(answer.json());
}

const save = (site: Installation, session: Session, id: string, expectedVersion: number, changes: readonly object[]) => site.call(session, { method: 'PUT', url: url(id), payload: { expectedVersion, changes } });
const change = (sourceId: string, held: boolean, sensitive = false) => ({ sourceId, held, sensitive });
const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
const grantsOf = (site: Installation, id: string) => site.sql('SELECT source_id, view_sensitive, granted_by FROM source_grants WHERE user_id = $1 ORDER BY source_id', [id]);
const events = (site: Installation, id: string) => site.sql("SELECT actor_id, actor_role, source_id, detail FROM audit_events WHERE action = 'admin.grants.update' AND resource_ref = $1 AND actor_role = 'administrator' ORDER BY source_id", [id]);
/** Holds the row of one person while `act` starts the saves that then wait on it, and lets them go once `waiting` of them do. */
async function held<Answer>(site: Installation, userId: string, waiting: number, act: () => Promise<Answer>[], change?: string): Promise<Answer[]> {
  const holder = new pg.Client({ connectionString: site.database.ownerUrl });
  const watcher = new pg.Client({ connectionString: site.database.adminUrl });
  await Promise.all([holder.connect(), watcher.connect()]);
  try {
    await holder.query('BEGIN');
    await holder.query(change ?? 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const pending = act();
    await expect.poll(async () => (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount, { timeout: 10_000 }).toBe(waiting);
    await holder.query('COMMIT');
    return await Promise.all(pending);
  } finally {
    await Promise.all([holder.end(), watcher.end()]);
  }
}
const sourcesOf = async (site: Installation, session: Session): Promise<string[]> => {
  const answer = await site.call(session, { method: 'GET', url: '/v1/me' });
  expect(answer.statusCode, answer.body).toBe(200);
  return (answer.json() as { sources: { sourceId: string }[] }).sources.map((source) => source.sourceId).sort();
};

describe('the grants of one person', () => {
  it.each(MODES)('are read and changed in %s, with one event for each source changed, and apply to an open session', async (mode) => {
    const { site, admin, other } = await started(mode);
    const before = await read(site, admin, other.userId);
    expect(before.sources.map(({ sourceId, held }) => [sourceId, held])).toEqual([['demo', true], ['second', true]]);
    expect(before).toMatchObject({ role: 'investigator', disabled: false, keptElsewhere: false });
    expect(before.preview).toBeUndefined();

    const answer = await save(site, admin, other.userId, before.version, [change('demo', true, true), change('second', false)]);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json()).toEqual({ version: before.version + 2 });
    expect(await grantsOf(site, other.userId)).toEqual([expect.objectContaining({ source_id: 'demo', view_sensitive: true, granted_by: admin.userId })]);
    expect((await events(site, other.userId)).map((event) => [event['actor_id'], event['source_id'], (event['detail'] as { grantChange: { change: string } }).grantChange.change])).toEqual([
      [admin.userId, 'demo', 'sensitive-on'],
      [admin.userId, 'second', 'revoked'],
    ]);
    expect(await sourcesOf(site, other)).toEqual(['demo']);

    const repeat = await save(site, admin, other.userId, before.version + 2, [change('demo', true, true), change('second', false)]);
    expect(repeat.json()).toEqual({ version: before.version + 2 });
    expect(await events(site, other.userId)).toHaveLength(2);
  });

  it('refuses a save at an older version, also of another source, and lets one of two saves at once through', async () => {
    const { site, admin, other } = await started('user_based');
    const { version } = await read(site, admin, other.userId);
    const both = await Promise.all([save(site, admin, other.userId, version, [change('demo', false)]), save(site, admin, other.userId, version, [change('second', false)])]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect(both.filter(({ statusCode }) => statusCode === 409).map(failure)).toEqual([[409, 'CONFLICT', 'grants-changed']]);
    expect(await grantsOf(site, other.userId)).toHaveLength(1);
    expect(await events(site, other.userId)).toHaveLength(1);
  });

  it('leaves a grant on a source that is not configured, also one that was away while the editor was open', async () => {
    const { site, admin, other } = await started('user_based');
    await site.sql("INSERT INTO sources (id, alias, connector, uri, database, secret_ref, synthetic, config_hash, identity_hash, removed_at) SELECT 'retired', 'Retired', connector, uri, database, secret_ref, synthetic, config_hash, identity_hash, now() FROM sources LIMIT 1");
    await site.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'retired', $1)", [other.userId]);
    await site.sql("UPDATE sources SET removed_at = now() WHERE id = 'second'");
    const opened = await read(site, admin, other.userId);
    expect(opened.keptElsewhere).toBe(true);
    expect(JSON.stringify(opened)).not.toMatch(/retired|Retired/);
    const refusals = [await save(site, admin, other.userId, opened.version, [change('second', false)]), await save(site, admin, other.userId, opened.version, [change('retired', false)]), await save(site, admin, other.userId, opened.version, [change('never-known', true)])];
    expect(refusals.map(failure)).toEqual(Array.from({ length: 3 }, () => [409, 'CONFLICT', 'source-not-configured']));
    await site.sql("UPDATE sources SET removed_at = NULL WHERE id = 'second'");
    expect((await save(site, admin, other.userId, opened.version, [change('demo', false)])).statusCode).toBe(200);
    expect((await grantsOf(site, other.userId)).map((row) => row['source_id'])).toEqual(['retired', 'second']);
  });

  it('takes access from a disabled person and gives or changes none', async () => {
    const { site, admin, other } = await started('user_based');
    await site.sql("DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'second'", [other.userId]);
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
    const { version, disabled } = await read(site, admin, other.userId);
    expect(disabled).toBe(true);
    for (const refused of [change('second', true), change('demo', true, true)]) expect(failure(await save(site, admin, other.userId, version, [refused]))).toEqual([409, 'CONFLICT', 'person-disabled']);
    expect((await save(site, admin, other.userId, version, [change('demo', false)])).statusCode).toBe(200);
    expect(await grantsOf(site, other.userId)).toEqual([]);
  });

  it('turns the sensitive grant on for an investigator alone, turns a stored one off and never alters one it is not told about', async () => {
    const { site, admin, other } = await started('user_based');
    await site.sql("UPDATE users SET role = 'viewer' WHERE id = $1", [other.userId]);
    await site.sql("UPDATE source_grants SET view_sensitive = true WHERE user_id = $1", [other.userId]);
    const opened = await read(site, admin, other.userId);
    expect(opened.preview).toEqual({ email: maskValue('jordan.example@example.com', 'email'), phone: maskValue('+1 555 010 0142', 'phone') });
    expect(opened.sources.map(({ sensitive }) => sensitive)).toEqual([true, true]);
    expect((await save(site, admin, other.userId, opened.version, [change('demo', true, false)])).statusCode).toBe(200);
    expect((await grantsOf(site, other.userId)).map((row) => row['view_sensitive'])).toEqual([false, true]);
    const after = await read(site, admin, other.userId);
    expect(failure(await save(site, admin, other.userId, after.version, [change('demo', true, true)]))).toEqual([409, 'CONFLICT', 'sensitive-not-allowed']);
  });

  it.each(MODES)('lets an administrator in %s change their own grants and gives them no access by assigning another person', async (mode) => {
    const { site, admin, other } = await started(mode);
    await site.sql('DELETE FROM source_grants WHERE user_id = ANY($1::uuid[])', [[admin.userId, other.userId]]);
    const theirs = await read(site, admin, other.userId);
    expect((await save(site, admin, other.userId, theirs.version, [change('demo', true)])).statusCode).toBe(200);
    expect(await sourcesOf(site, admin)).toEqual([]);

    const own = await read(site, admin, admin.userId);
    const given = await save(site, admin, admin.userId, own.version, [change('second', true)]);
    expect([given.statusCode, given.json()]).toEqual([200, { version: own.version + 1 }]);
    expect(await sourcesOf(site, admin)).toEqual(['second']);
    const taken = await save(site, admin, admin.userId, own.version + 1, [change('second', false)]);
    expect(taken.statusCode, taken.body).toBe(200);
    expect(await sourcesOf(site, admin)).toEqual([]);
    expect(adminUsersResponseSchema.parse((await site.call(admin, { method: 'GET', url: '/v1/admin/users' })).json()).items.length).toBeGreaterThan(0);
  });

  it('records the change the host command records, with the Administrator in place of the system', async () => {
    const { site, admin, other } = await started('user_based');
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [other.userId]);
    const { version } = await read(site, admin, other.userId);
    expect((await save(site, admin, other.userId, version, [change('demo', true, true)])).statusCode).toBe(200);
    const rows = () => site.sql("SELECT actor_id, actor_role, result, resource_type, source_id, detail FROM audit_events WHERE action = 'admin.grants.update' AND resource_ref = $1 ORDER BY at, id", [other.userId]);
    const [byConsole] = await rows();
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [other.userId]);
    const written: unknown[] = [];
    const pool = new pg.Pool({ connectionString: site.database.appUrl });
    try {
      await grantAccess(pool, { person: other.userId, sourceId: 'demo', viewSensitive: true }, { writer: { record: async (event) => { written.push(event); } }, newId: () => 'host-trace' });
    } finally {
      await pool.end();
    }
    const after = await read(site, admin, other.userId);
    const { grantChange } = byConsole?.['detail'] as { grantChange: { change: string; viewSensitive: boolean } };
    expect([byConsole?.['actor_id'], byConsole?.['actor_role'], byConsole?.['result'], byConsole?.['resource_type'], byConsole?.['source_id']]).toEqual([admin.userId, 'administrator', 'success', 'user', 'demo']);
    expect(written).toEqual([expect.objectContaining({ actorRole: 'system', result: 'success', resourceType: 'user', resourceRef: other.userId, sourceId: 'demo', detail: { grantChange: { change: grantChange.change, viewSensitive: grantChange.viewSensitive, grantsVersion: after.version } } })]);
  });

  it('stores an own change and refuses its answer to an Administrator who stopped being one while it was saved', async () => {
    const { site, admin } = await started('user_based');
    const own = await read(site, admin, admin.userId);
    await site.sql("CREATE FUNCTION demote_on_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE users SET role = 'viewer' WHERE id = OLD.user_id; RETURN OLD; END $$");
    await site.sql('CREATE TRIGGER demote_on_grant AFTER DELETE ON source_grants FOR EACH ROW EXECUTE FUNCTION demote_on_grant()');
    const answer = await save(site, admin, admin.userId, own.version, [change('demo', false)]);
    expect(failure(answer)).toEqual([403, 'ACCESS_DENIED', undefined]);
    expect(answer.body).not.toContain('version');
    expect((await grantsOf(site, admin.userId)).map((row) => row['source_id'])).toEqual(['second']);
  });

  it('answers an Administrator who is disabled as they change their own grants as signed out, with the change stored', async () => {
    const { site, admin } = await started('user_based');
    const own = await read(site, admin, admin.userId);
    await site.sql("CREATE FUNCTION disable_on_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE users SET status = 'disabled' WHERE id = OLD.user_id; RETURN OLD; END $$");
    await site.sql('CREATE TRIGGER disable_on_grant AFTER DELETE ON source_grants FOR EACH ROW EXECUTE FUNCTION disable_on_grant()');
    const answer = await save(site, admin, admin.userId, own.version, [change('demo', false)]);
    expect(failure(answer)).toEqual([401, 'UNAUTHENTICATED', undefined]);
    expect((await grantsOf(site, admin.userId)).map((row) => row['source_id'])).toEqual(['second']);
    expect(await events(site, admin.userId)).toHaveLength(1);
  });

  it('keeps the change of another person, and says the caller’s access changed, when it did before the answer', async () => {
    const { site, admin, other } = await started('user_based');
    const { version } = await read(site, admin, other.userId);
    await site.sql(`CREATE FUNCTION demote_caller() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE users SET role = 'viewer' WHERE id = '${admin.userId}'; RETURN OLD; END $$`);
    await site.sql('CREATE TRIGGER demote_caller AFTER DELETE ON source_grants FOR EACH ROW EXECUTE FUNCTION demote_caller()');
    expect(failure(await save(site, admin, other.userId, version, [change('demo', false)]))).toEqual([409, 'CONFLICT', 'read-access-changed']);
    expect((await grantsOf(site, other.userId)).map((row) => row['source_id'])).toEqual(['second']);
    expect(await events(site, other.userId)).toHaveLength(1);
  });

  it('looks at the caller again under the lock, and changes nothing for one demoted while the save waited', async () => {
    const { site, admin, other } = await started('user_based');
    const { version } = await read(site, admin, other.userId);
    const [answer] = await held(site, admin.userId, 1, () => [save(site, admin, other.userId, version, [change('demo', false)])], "UPDATE users SET role = 'viewer' WHERE id = $1");
    expect(answer && failure(answer)).toEqual([409, 'CONFLICT', 'read-access-changed']);
    expect(await grantsOf(site, other.userId)).toHaveLength(2);
    expect(await events(site, other.userId)).toHaveLength(0);
  });

  it('shows a change of the page to the host listing, and refuses a save made before a change by the host command', async () => {
    const { site, admin, other } = await started('user_based');
    const { version } = await read(site, admin, other.userId);
    expect((await save(site, admin, other.userId, version, [change('second', false)])).statusCode).toBe(200);
    const pool = new pg.Pool({ connectionString: site.database.appUrl });
    try {
      expect((await listGrants(pool, other.userId))?.[0]?.grants).toEqual([{ sourceId: 'demo', viewSensitive: false }]);
      const opened = await read(site, admin, other.userId);
      await revokeAccess(pool, { person: other.userId, sourceId: 'demo' }, { writer: { record: async () => undefined }, newId: () => 'host-trace' });
      expect(failure(await save(site, admin, other.userId, opened.version, [change('second', true)]))).toEqual([409, 'CONFLICT', 'grants-changed']);
    } finally {
      await pool.end();
    }
    expect(await grantsOf(site, other.userId)).toEqual([]);
  });

  it.each(['viewer', 'investigator'])('applies a grant added or removed by the page to the next read of the open session of a %s', async (role) => {
    const { site, admin, other } = await started('user_based');
    await site.sql('UPDATE users SET role = $2 WHERE id = $1', [other.userId, role]);
    const readOfSource = () => site.call(other, { method: 'GET', url: '/v1/sources/second/profile' });
    expect((await readOfSource()).statusCode).toBe(200);
    const { version } = await read(site, admin, other.userId);
    expect((await save(site, admin, other.userId, version, [change('second', false)])).statusCode).toBe(200);
    expect(failure(await readOfSource())).toEqual([404, 'NOT_FOUND', undefined]);
    expect((await save(site, admin, other.userId, version + 1, [change('second', true)])).statusCode).toBe(200);
    expect((await readOfSource()).statusCode).toBe(200);
  });

  it('lets two administrators change each other at once without a deadlock', async () => {
    const { site, admin, other } = await started('user_based');
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    const holds = async (id: string) => (await grantsOf(site, id)).some((row) => row['source_id'] === 'demo');
    const changes = async () => (await site.sql("SELECT 1 FROM audit_events WHERE action = 'admin.grants.update' AND actor_role = 'administrator'")).length;
    const lowest = [admin.userId, other.userId].sort()[0] ?? '';
    for (let round = 0; round < 4; round += 1) {
      const versions = [await read(site, admin, other.userId), await read(site, other, admin.userId)] as const;
      const wanted = round % 2 !== 0;
      const targets = [other.userId, admin.userId];
      const before = [await holds(other.userId), await holds(admin.userId)];
      const recorded = await changes();
      // both wait on the row that each locks first, so the two saves cross
      const answers = await held(site, lowest, 2, () => [save(site, admin, other.userId, versions[0].version, [change('demo', wanted)]), save(site, other, admin.userId, versions[1].version, [change('demo', wanted)])]);
      expect(answers.some(({ statusCode }) => statusCode === 200)).toBe(true);
      // one that lost the race sees its own access changed and may have stored nothing
      for (const answer of answers) if (answer.statusCode !== 200) expect(failure(answer)).toEqual([409, 'CONFLICT', 'read-access-changed']);
      const after = [await holds(other.userId), await holds(admin.userId)];
      for (const [index, answer] of answers.entries()) if (answer.statusCode === 200) expect(await holds(targets[index] ?? '')).toBe(wanted);
      expect((await changes()) - recorded).toBe(after.filter((value, index) => value !== before[index]).length);
    }
  });

  it('refuses everyone but an administrator, an account the mode does not list, a body it does not take and a request without proof', async () => {
    const { site, admin, other } = await started('user_based');
    const { version } = await read(site, admin, other.userId);
    for (const answer of [await site.call(other, { method: 'GET', url: url(admin.userId) }), await save(site, other, admin.userId, 0, [change('demo', false)])]) expect(failure(answer)).toEqual([403, 'ACCESS_DENIED', undefined]);
    const unlisted = '0192f000-0000-7000-8000-000000000301';
    await site.sql("INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'https://another-provider.example', 'elsewhere', 'Never Listed', 'viewer')", [unlisted]);
    for (const id of [unlisted, '0192f000-0000-7000-8000-000000000999', 'not-an-id']) {
      expect(failure(await site.call(admin, { method: 'GET', url: url(id) }))).toEqual([404, 'NOT_FOUND', undefined]);
      expect(failure(await save(site, admin, id, 0, [change('demo', true)]))).toEqual([404, 'NOT_FOUND', undefined]);
    }
    const bodies = [{ expectedVersion: version, changes: [] }, { expectedVersion: version, changes: [change('demo', true), change('demo', false)] }, { expectedVersion: -1, changes: [change('demo', true)] }, { changes: [change('demo', true)] }, { expectedVersion: version, changes: [change('demo', false, true)] }, { expectedVersion: version, changes: [change('demo', true)], grants: [] }];
    for (const payload of bodies) expect(failure(await site.call(admin, { method: 'PUT', url: url(other.userId), payload }))).toEqual([400, 'INVALID_REQUEST', undefined]);
    const unproved = await site.call(admin, { method: 'PUT', url: url(other.userId), payload: { expectedVersion: version, changes: [change('demo', false)] }, headers: { 'x-neburyx-proof': '' } });
    expect(unproved.statusCode).toBe(403);
    expect(await grantsOf(site, other.userId)).toHaveLength(2);
    expect(await events(site, other.userId)).toHaveLength(0);
  });

  it('refuses the emergency account the same way whatever is sent', async () => {
    const { site, admin } = await started('sso', { breakGlass: true });
    const account = await site.makeBreakGlass('emergency.grants');
    const session = await account.signIn();
    for (const payload of [{ expectedVersion: 0, changes: [change('demo', false)] }, { nonsense: true }]) expect(failure(await site.call(admin, { method: 'PUT', url: url(session.userId), payload }))).toEqual([409, 'CONFLICT', 'not-editable']);
    expect(failure(await site.call(admin, { method: 'GET', url: url(session.userId) }))).toEqual([409, 'CONFLICT', 'not-editable']);
    // and they may use the editor on others
    const listed = adminUsersResponseSchema.parse((await site.call(session, { method: 'GET', url: '/v1/admin/users' })).json()).items.find(({ breakGlass }) => !breakGlass);
    expect((await site.call(session, { method: 'GET', url: url(listed?.id ?? '') })).statusCode).toBe(200);
  });

  it('gives nothing and changes nothing when the event cannot be stored', async () => {
    const { site, admin, other } = await started('user_based');
    const { version } = await read(site, admin, other.userId);
    await site.sql("CREATE FUNCTION refuse_grant_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('admin.grants.update', 'user.grants.read') THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$");
    await site.sql('CREATE TRIGGER refuse_grant_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_grant_events()');
    const answer = await site.call(admin, { method: 'GET', url: url(other.userId) });
    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(answer.body).not.toContain('sources');
    expect(failure(await save(site, admin, other.userId, version, [change('demo', false)]))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await grantsOf(site, other.userId)).toHaveLength(2);
    const [{ grants_version: after }] = (await site.sql('SELECT grants_version FROM users WHERE id = $1', [other.userId])) as [{ grants_version: number }];
    expect(after).toBe(version);
  });
});
