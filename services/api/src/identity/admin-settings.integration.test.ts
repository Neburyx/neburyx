import { adminSettingsResponseSchema } from '@neburyx/contracts';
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
