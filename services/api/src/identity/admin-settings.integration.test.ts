import { adminAiDataResponseSchema, adminSettingsResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { MODES, useInstallations } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const page = { method: 'GET', url: '/v1/admin/settings' } as const;

describe('the settings of the console', () => {
  it.each(MODES)('are read by an Administrator only, and with no source grant, in %s', async (mode) => {
    const site = await install(mode);
    expect((await site.call(undefined, page)).statusCode).toBe(401);
    const person = await site.signIn(site.people.first);
    for (const role of ['viewer', 'investigator']) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, role]);
      const denied = await site.call(person, page);
      expect(denied.statusCode).toBe(403);
      expect(denied.headers['cache-control']).toBe('no-store');
      expect(denied.body).not.toContain('features.');
    }
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [person.userId]);
    const answer = await site.call(person, page);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    const body = adminSettingsResponseSchema.parse(answer.json());
    expect(body.items.map(({ key }) => key)).toEqual(['features.ask', 'features.summary', 'features.assistant']);
    expect(body.changes).toEqual([]);
    expect((await site.call(person, { ...page, url: `${page.url}?key=features.ask` })).statusCode).toBe(400);
    const events = await site.sql("SELECT result FROM audit_events WHERE actor_id = $1 AND action = 'access.denied'", [person.userId]);
    expect(events).toHaveLength(2);
  });

  it.each(MODES)('the model and destinations of the AI features are read by an Administrator only, in %s', async (mode) => {
    const site = await install(mode);
    const aiData = { method: 'GET', url: '/v1/admin/ai-data' } as const;
    const connectionTest = { method: 'POST', url: '/v1/admin/ai-data/connection-test' } as const;
    expect((await site.call(undefined, aiData)).statusCode).toBe(401);
    expect((await site.call(undefined, connectionTest)).statusCode).toBeGreaterThanOrEqual(401);
    const person = await site.signIn(site.people.first);
    for (const role of ['viewer', 'investigator', null]) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, role]);
      const denied = await site.call(person, aiData);
      expect(denied.statusCode, String(role)).toBe(403);
      expect(denied.body).not.toContain('policy');
      expect((await site.call(person, connectionTest)).statusCode, String(role)).toBe(403);
    }
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    const answer = await site.call(person, aiData);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(() => adminAiDataResponseSchema.parse(answer.json())).not.toThrow();
    expect((await site.call(person, { ...aiData, url: `${aiData.url}?feature=ask` })).statusCode).toBe(400);
  });

  it('are read by the emergency Administrator', async () => {
    const site = await install('sso', { breakGlass: true });
    const account = await site.makeBreakGlass('emergency.settings');
    const answer = await site.call(await account.signIn(), page);
    expect(answer.statusCode, answer.body).toBe(200);
  });

  it.each(MODES)('lists the ten newest saved changes with their authors in %s', async (mode) => {
    const site = await install(mode);
    const admin = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    for (let version = 2; version <= 13; version += 1) {
      await site.sql("INSERT INTO settings (key, version, value, updated_by, updated_at) VALUES ('features.ask', $1::integer, $2::jsonb, $3, now() + make_interval(secs => $1::integer))", [version, String(version % 2 !== 0), admin.userId]);
    }
    const body = adminSettingsResponseSchema.parse((await site.call(admin, page)).json());
    expect(body.changes.map(({ version }) => version)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4]);
    expect(body.changes[0]).toMatchObject({ key: 'features.ask', from: false, to: true, by: expect.any(String) });
    expect(body.items[0]).toMatchObject({ version: 13, saved: true, origin: 'console' });
  });

  it.each(MODES)('show the audit retention and take a versioned, recorded change of it, in %s', async (mode) => {
    const site = await install(mode);
    const admin = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    const shown = async () => adminSettingsResponseSchema.parse((await site.call(admin, page)).json());
    const put = (value: unknown, expectedVersion: number) => site.call(admin, { method: 'PUT', url: `${page.url}/retention.audit_days`, payload: { value, expectedVersion } });
    const rows = () => site.sql("SELECT version, value FROM settings WHERE key = 'retention.audit_days' ORDER BY version");
    const events = () => site.sql("SELECT resource_ref, detail FROM audit_events WHERE action = 'admin.settings.update' ORDER BY (detail->'setting'->>'version')::int");
    expect((await shown()).retention).toEqual({ days: 365, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, asOf: expect.any(String) });

    for (const value of [89, 90.5, true, 2_147_483_648]) expect((await put(value, 1)).statusCode, String(value)).toBe(400);
    // the value in force writes nothing
    expect((await put(365, 1)).json()).toMatchObject({ days: 365, origin: 'default', version: 1 });
    expect(await rows()).toEqual([]);

    const saved = await put(730, 1);
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ days: 730, origin: 'console', saved: 730, savedUnreadable: false, version: 2, changeable: true, asOf: expect.any(String) });
    expect((await put(90, 1)).statusCode).toBe(409);
    expect((await put(90, 2)).statusCode).toBe(200);
    expect(await rows()).toEqual([{ version: 2, value: 730 }, { version: 3, value: 90 }]);
    expect(await events()).toEqual([
      { resource_ref: 'retention.audit_days', detail: { setting: { key: 'retention.audit_days', from: 365, to: 730, version: 2 } } },
      { resource_ref: 'retention.audit_days', detail: { setting: { key: 'retention.audit_days', from: 730, to: 90, version: 3 } } },
    ]);
    const after = await shown();
    expect(after.retention).toMatchObject({ days: 90, version: 3 });
    expect(after.changes.map(({ key, from, to }) => [key, from, to])).toEqual([['retention.audit_days', 730, 90], ['retention.audit_days', 365, 730]]);

    // a row that cannot be read: no number, and the changes it belongs to are left out without failing the answer
    await site.sql("INSERT INTO settings (key, version, value, updated_by) VALUES ('retention.audit_days', 4, '89'::jsonb, $1)", [admin.userId]);
    const broken = await shown();
    expect(broken.retention).toMatchObject({ days: null, savedUnreadable: true, changeable: false });
    expect(broken.changes.map(({ version }) => version)).toEqual([3, 2]);
  });

  it.each(MODES)('hold on the server from the next request after they are saved, in %s', async (mode) => {
    const site = await install(mode);
    const person = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [person.userId]);
    const threads = { method: 'GET', url: '/v1/assistant/threads' } as const;
    const assistantStatus = async () => (await site.call(person, { method: 'GET', url: '/v1/ai/status' })).json().assistant.available as boolean;
    const save = (version: number, value: boolean) => site.sql("INSERT INTO settings (key, version, value, updated_by, updated_at) VALUES ('features.assistant', $1::integer, $2::jsonb, $3, now())", [version, String(value), person.userId]);
    const before = await site.call(person, threads);
    expect(before.statusCode, before.body).toBe(200);
    const availableBefore = await assistantStatus();

    await save(2, false);
    const refused = await site.call(person, threads);
    expect([refused.statusCode, refused.json().error.details]).toEqual([403, { reason: 'ai-off' }]);
    expect(await assistantStatus()).toBe(false);
    const events = await site.sql("SELECT detail FROM audit_events WHERE actor_id = $1 AND action = 'ai.route_refused'", [person.userId]);
    expect(events).toHaveLength(1);

    await save(3, true);
    expect((await site.call(person, threads)).statusCode).toBe(200);
    expect(await assistantStatus()).toBe(availableBefore);
  });
});

const put = (key: string, payload: object) => ({ method: 'PUT', url: `/v1/admin/settings/${key}`, payload }) as const;
const off = (expectedVersion: number) => put('features.ask', { value: false, expectedVersion });

type Site = Awaited<ReturnType<typeof install>>;

async function administrator(site: Site) {
  const session = await site.signIn(site.people.first);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
  return session;
}

const rows = (site: Site) => site.sql('SELECT key, version, value, updated_by FROM settings ORDER BY key, version');
const changeEvents = (site: Site) => site.sql("SELECT actor_id, resource_type, resource_ref, detail FROM audit_events WHERE action = 'admin.settings.update' ORDER BY detail->'setting'->>'version'");

/** A trigger of the test's own on a table, to fail or hold what the application writes to it. */
async function trigger(site: Site, when: string, table: string, body: string, options = '') {
  await site.sql(`CREATE FUNCTION test_${table}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body} RETURN NEW; END $$`);
  await site.sql(`CREATE ${options === '' ? '' : 'CONSTRAINT '}TRIGGER test_${table} ${when} INSERT ON ${table} ${options} FOR EACH ROW EXECUTE FUNCTION test_${table}()`);
  return () => site.sql(`DROP TRIGGER test_${table} ON ${table}`).then(() => site.sql(`DROP FUNCTION test_${table}()`));
}

describe('a change of a setting of the console', () => {
  it.each(MODES)('commits one version and one event, and the value in force asked again writes nothing, in %s', async (mode) => {
    const site = await install(mode);
    const admin = await administrator(site);
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [admin.userId]);
    const same = await site.call(admin, put('features.ask', { value: true, expectedVersion: 1 }));
    expect([same.statusCode, same.json()], same.body).toEqual([200, expect.objectContaining({ version: 1, saved: null, on: true })]);
    expect(await rows(site)).toEqual([]);

    const saved = await site.call(admin, off(1));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toEqual({ key: 'features.ask', on: false, available: false, reason: 'console', origin: 'console', changeable: true, version: 2, saved: false });
    expect(await rows(site)).toEqual([{ key: 'features.ask', version: 2, value: false, updated_by: admin.userId }]);
    expect(await changeEvents(site)).toEqual([{ actor_id: admin.userId, resource_type: 'setting', resource_ref: 'features.ask', detail: { setting: { key: 'features.ask', from: true, to: false, version: 2 } } }]);

    expect((await site.call(admin, off(2))).json()).toMatchObject({ version: 2 });
    for (const stale of [off(1), put('features.ask', { value: true, expectedVersion: 1 }), off(7)]) {
      const conflict = await site.call(admin, stale);
      expect([conflict.statusCode, conflict.json().error.code, conflict.json().error.details]).toEqual([409, 'CONFLICT', undefined]);
    }
    expect(await rows(site)).toHaveLength(1);
    expect((await site.call(admin, put('features.ask', { value: true, expectedVersion: 2 }))).json()).toMatchObject({ on: true, version: 3, saved: true, reason: null });
    expect(await changeEvents(site)).toHaveLength(2);

    const audit = await site.call(admin, { method: 'GET', url: '/v1/admin/audit' });
    expect(audit.statusCode, audit.body).toBe(200);
    const listed = (audit.json().items as { action: string }[]).filter(({ action }) => action === 'admin.settings.update');
    expect(listed).toHaveLength(2);
    expect(listed.at(-1)).toMatchObject({
      resource: { type: 'setting', ref: 'features.ask' },
      details: [{ field: 'settingBefore', value: 'on' }, { field: 'settingAfter', value: 'off' }, { field: 'settingVersion', value: 2 }],
    });
  });

  it.each(MODES)('is refused to everyone but an Administrator with the request proof, in %s', async (mode) => {
    const site = await install(mode);
    expect((await site.call(undefined, off(1))).statusCode).toBe(401);
    const person = await site.signIn(site.people.first);
    for (const role of ['viewer', 'investigator', null]) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, role]);
      expect((await site.call(person, off(1))).statusCode, String(role)).toBe(403);
    }
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    for (const proof of [{ 'x-neburyx-proof': '' }, { 'x-neburyx-proof': 'wrong' }]) {
      expect((await site.call(person, { ...off(1), headers: proof })).statusCode).toBe(403);
    }
    const events = await site.sql("SELECT result FROM audit_events WHERE action = 'access.denied' AND result = 'denied'");
    expect(events.length).toBeGreaterThanOrEqual(5);
    expect(await rows(site)).toEqual([]);
    expect(await changeEvents(site)).toEqual([]);
  });

  it.each(MODES)('is closed, to read and to write, from the request after an Administrator is demoted, in %s', async (mode) => {
    const site = await install(mode);
    const admin = await administrator(site);
    expect((await site.call(admin, page)).statusCode).toBe(200);
    for (const role of ['viewer', 'investigator', null]) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [admin.userId, role]);
      for (const request of [page, off(1)]) {
        const denied = await site.call(admin, request);
        expect(denied.statusCode, `${String(role)} ${request.method}`).toBe(403);
        expect(denied.body).not.toContain('features.');
      }
    }
    expect(await rows(site)).toEqual([]);
    expect(await changeEvents(site)).toEqual([]);
  });

  it('is made by the emergency Administrator', async () => {
    const site = await install('sso', { breakGlass: true });
    const account = await site.makeBreakGlass('emergency.change');
    const session = await account.signIn();
    const saved = await site.call(session, off(1));
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await changeEvents(site)).toEqual([expect.objectContaining({ actor_id: session.userId })]);
  });

  it('is refused for a key that does not exist and for a body that is not the two fields', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    expect((await site.call(admin, put('retention.auditDays', { value: true, expectedVersion: 1 }))).statusCode).toBe(404);
    for (const payload of [{}, { value: false }, { value: 'off', expectedVersion: 1 }, { value: false, expectedVersion: 0 }, { value: false, expectedVersion: 2147483647 }, { value: false, expectedVersion: 1, note: 'x' }]) {
      const answer = await site.call(admin, put('features.ask', payload));
      expect([answer.statusCode, answer.json().error.code], JSON.stringify(payload)).toEqual([400, 'INVALID_REQUEST']);
    }
    expect((await site.call(admin, { ...off(1), url: '/v1/admin/settings/features.ask?force=1' })).statusCode).toBe(400);
    expect(await rows(site)).toEqual([]);
  });

  it.each<{ held: string; env: Readonly<Record<string, string>>; reason: string }>([
    { held: 'the environment turns it off', env: { NEBURYX_ASK_ENABLED: 'off' }, reason: 'setting-pinned' },
    { held: 'no provider is configured', env: { NEBURYX_ASK_API_KEY: '' }, reason: 'setting-no-provider' },
  ])('is refused where $held', async ({ env, reason }) => {
    const site = await install('user_based', { env });
    const admin = await administrator(site);
    const answer = await site.call(admin, off(1));
    expect([answer.statusCode, answer.json().error.details], answer.body).toEqual([409, { reason }]);
    expect(await rows(site)).toEqual([]);
    expect(await changeEvents(site)).toEqual([]);
  });

  it('of the audit retention is not made when its event cannot be written, when the person changed or when the deployment pins it', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    const put = () => site.call(admin, { method: 'PUT', url: `${page.url}/retention.audit_days`, payload: { value: 90, expectedVersion: 1 } });
    const saved = () => site.sql("SELECT 1 FROM settings WHERE key = 'retention.audit_days'");
    const allow = await trigger(site, 'BEFORE', 'audit_events', "IF NEW.action = 'admin.settings.update' THEN RAISE EXCEPTION 'refused by the test'; END IF;");
    const unrecorded = await put();
    expect([unrecorded.statusCode, unrecorded.json().error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await saved()).toEqual([]);
    await allow();
    await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [admin.userId]);
    expect((await put()).statusCode).toBe(403);
    expect(await saved()).toEqual([]);

    const pinned = await install('user_based', { env: { NEBURYX_AUDIT_RETENTION_DAYS: '400' } });
    const other = await administrator(pinned);
    const refused = await pinned.call(other, { method: 'PUT', url: `${page.url}/retention.audit_days`, payload: { value: 730, expectedVersion: 1 } });
    expect([refused.statusCode, refused.json().error.details]).toEqual([409, { reason: 'setting-pinned' }]);
    const shown = adminSettingsResponseSchema.parse((await pinned.call(other, page)).json()).retention;
    expect(shown).toEqual({ days: 400, origin: 'deployment', saved: null, savedUnreadable: false, version: 1, changeable: false, asOf: expect.any(String) });
    expect(await pinned.sql("SELECT 1 FROM settings WHERE key = 'retention.audit_days'")).toEqual([]);
  });

  it('of the audit retention stores and records nothing over a saved value that cannot be read', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    await site.sql("INSERT INTO settings (key, version, value, updated_by) VALUES ('retention.audit_days', 2, '89'::jsonb, $1)", [admin.userId]);
    const answer = await site.call(admin, { method: 'PUT', url: `${page.url}/retention.audit_days`, payload: { value: 730, expectedVersion: 2 } });
    expect([answer.statusCode, answer.json().error.code]).toEqual([500, 'INTERNAL_ERROR']);
    expect(await site.sql("SELECT version FROM settings WHERE key = 'retention.audit_days'")).toEqual([{ version: 2 }]);
    expect(await changeEvents(site)).toEqual([]);
  });

  it('of a day retention the mapping file sets is refused, and nothing is stored', async () => {
    const site = await install('user_based', { retention: { exports_days: 7, deleted_investigations_days: 45 } });
    const admin = await administrator(site);
    for (const key of ['retention.exports_days', 'retention.deleted_investigations_days']) {
      const answer = await site.call(admin, { method: 'PUT', url: `${page.url}/${key}`, payload: { value: 90, expectedVersion: 1 } });
      expect([answer.statusCode, answer.json().error.code, answer.json().error.details.reason], key).toEqual([409, 'CONFLICT', 'setting-pinned']);
    }
    expect(await site.sql("SELECT 1 FROM settings WHERE key LIKE 'retention.%'")).toEqual([]);
    expect(await changeEvents(site)).toEqual([]);
    const shown = adminSettingsResponseSchema.parse((await site.call(admin, page)).json());
    expect([shown.exportRetention, shown.deletedRetention]).toMatchObject([{ days: 7, origin: 'deployment', changeable: false }, { days: 45, origin: 'deployment', changeable: false }]);
  });

  it('gives no number and no audit export while a saved day retention cannot be read', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    await site.sql("INSERT INTO settings (key, version, value, updated_by) SELECT k, 2, '0'::jsonb, $1 FROM unnest(ARRAY['retention.exports_days', 'retention.deleted_investigations_days']) k", [admin.userId]);
    const shown = adminSettingsResponseSchema.parse((await site.call(admin, page)).json());
    expect([shown.exportRetention, shown.deletedRetention]).toMatchObject([{ days: null, savedUnreadable: true }, { days: null, savedUnreadable: true }]);
    expect(shown.changes).toEqual([]);
    const made = await site.call(admin, { method: 'POST', url: '/v1/admin/audit/exports', payload: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z' }, headers: { 'idempotency-key': 'retention-unreadable' } });
    expect([made.statusCode, made.json().error.code]).toEqual([503, 'RETENTION_UNAVAILABLE']);
    expect(await site.sql('SELECT 1 FROM exports')).toEqual([]);
  });

  it('of the export retention is versioned and recorded, and not made without its event', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    const url = `${page.url}/retention.exports_days`;
    const put = (value: unknown, expectedVersion: number) => site.call(admin, { method: 'PUT', url, payload: { value, expectedVersion } });
    const saved = () => site.sql("SELECT version, value FROM settings WHERE key = 'retention.exports_days' ORDER BY version");
    for (const value of [0, 366, 1.5, true]) expect((await put(value, 1)).statusCode, String(value)).toBe(400);
    expect((await put(7, 1)).json()).toMatchObject({ days: 7, origin: 'default', version: 1 });
    const allow = await trigger(site, 'BEFORE', 'audit_events', "IF NEW.action = 'admin.settings.update' THEN RAISE EXCEPTION 'refused by the test'; END IF;");
    const unrecorded = await put(90, 1);
    expect([unrecorded.statusCode, unrecorded.json().error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await saved()).toEqual([]);
    await allow();

    expect((await put(90, 1)).json()).toEqual({ days: 90, origin: 'console', saved: 90, savedUnreadable: false, version: 2, changeable: true });
    expect((await put(30, 1)).statusCode).toBe(409);
    expect(await saved()).toEqual([{ version: 2, value: 90 }]);
    expect(await changeEvents(site)).toMatchObject([{ resource_ref: 'retention.exports_days', detail: { setting: { key: 'retention.exports_days', from: 7, to: 90, version: 2 } } }]);
    const shown = adminSettingsResponseSchema.parse((await site.call(admin, page)).json());
    expect(shown.changes.map(({ key, from, to }) => [key, from, to])).toEqual([['retention.exports_days', 7, 90]]);
    // the restore window is saved the same way, and recorded from its own default
    const window = await site.call(admin, { method: 'PUT', url: `${page.url}/retention.deleted_investigations_days`, payload: { value: 14, expectedVersion: 1 } });
    expect(window.json()).toMatchObject({ days: 14, origin: 'console', version: 2 });
    expect((await changeEvents(site)).map(({ resource_ref }) => resource_ref).sort()).toEqual(['retention.deleted_investigations_days', 'retention.exports_days']);
    expect(adminSettingsResponseSchema.parse((await site.call(admin, page)).json()).changes.map(({ key, from, to }) => [key, from, to])).toContainEqual(['retention.deleted_investigations_days', 30, 14]);
  });

  it('is not made when its event cannot be written or the commit fails', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    const allow = await trigger(site, 'BEFORE', 'audit_events', "IF NEW.action = 'admin.settings.update' THEN RAISE EXCEPTION 'refused by the test'; END IF;");
    const unrecorded = await site.call(admin, off(1));
    expect([unrecorded.statusCode, unrecorded.json().error.code]).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await rows(site)).toEqual([]);
    await allow();

    const release = await trigger(site, 'AFTER', 'settings', "RAISE EXCEPTION 'refused by the test at commit';", 'DEFERRABLE INITIALLY DEFERRED');
    expect((await site.call(admin, off(1))).statusCode).toBe(500);
    expect(await rows(site)).toEqual([]);
    expect(await changeEvents(site)).toEqual([]);
    await release();
    expect((await site.call(admin, off(1))).statusCode).toBe(200);
  });

  it.each(MODES)('holds on every application over the database, and still holds once the environment no longer pins it, in %s', async (mode) => {
    const site = await install(mode);
    const admin = await administrator(site);
    const second = await site.startBeside();
    const status = async (send: typeof site.call) => (await send(admin, { method: 'GET', url: '/v1/ai/status' })).json().ask.available as boolean;
    expect(await status(second)).toBe(true);
    expect((await site.call(admin, off(1))).statusCode).toBe(200);
    expect(await status(second)).toBe(false);

    const pinned = await site.startBeside({ NEBURYX_ASK_ENABLED: 'off' });
    const read = async (send: typeof site.call) => adminSettingsResponseSchema.parse((await send(admin, page)).json()).items[0];
    expect(await read(pinned)).toMatchObject({ on: false, reason: 'deployment', changeable: false, saved: false });
    const refused = await pinned(admin, put('features.ask', { value: true, expectedVersion: 2 }));
    expect([refused.statusCode, refused.json().error.details]).toEqual([409, { reason: 'setting-pinned' }]);

    const unpinned = await site.startBeside();
    expect(await read(unpinned)).toMatchObject({ on: false, reason: 'console', saved: false, version: 2 });
    expect(await status(unpinned)).toBe(false);
  });

  /** Holds every insert of a setting for a while, and waits until one is held: the lock is how another role sees it. */
  async function held(site: Site) {
    const release = await trigger(site, 'BEFORE', 'settings', 'PERFORM pg_advisory_xact_lock_shared(7); PERFORM pg_sleep(1.5);');
    return {
      release,
      async reached(): Promise<void> {
        await expect.poll(async () => (await site.sql("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND objid = 7")).length, { timeout: 5000, interval: 20 }).toBeGreaterThan(0);
      },
    };
  }

  it.each(MODES)('is refused when the person changed while it was being made, in %s', async (mode) => {
    const site = await install(mode);
    const admin = await administrator(site);
    const hold = await held(site);
    for (const changed of ["UPDATE users SET role = 'investigator' WHERE id = $1", 'DELETE FROM sessions WHERE user_id = $1']) {
      const answered = site.call(admin, off(1)).then((answer) => answer);
      await hold.reached();
      await site.sql(changed, [admin.userId]);
      expect([401, 403, 409], changed).toContain((await answered).statusCode);
      expect(await rows(site)).toEqual([]);
      expect(await changeEvents(site)).toEqual([]);
      await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    }
  });

  it('keeps one of two changes of the same version', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    const hold = await held(site);
    const first = site.call(admin, off(1)).then((answer) => answer);
    await hold.reached();
    const second = await site.call(admin, off(1));
    expect([(await first).statusCode, second.statusCode].sort()).toEqual([200, 409]);
    expect(await rows(site)).toHaveLength(1);
    expect(await changeEvents(site)).toHaveLength(1);
  });
});
