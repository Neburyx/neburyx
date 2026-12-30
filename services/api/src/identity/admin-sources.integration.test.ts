import { adminSourcesResponseSchema } from '@neburyx/contracts';
import { baseSource } from '../testing/mapping.js';
import { describe, expect, it } from 'vitest';
import { MODES, useInstallations } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const page = { method: 'GET', url: '/v1/admin/sources' } as const;

describe('the Sources page in Administration', () => {
  it.each(MODES)('omits an ungranted configured source from the answer and audit in %s', async (mode) => {
    const hidden = 'synthetic-held-back';
    const site = await install(mode, { moreSources: [baseSource({ id: hidden, uri: 'neo4j+s://hidden.invalid:7813' })] });
    const person = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    await site.sql('DELETE FROM source_grants WHERE source_id = $1 AND user_id = $2', [hidden, person.userId]);
    const result = await site.call(person, page);
    expect(result.statusCode).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(adminSourcesResponseSchema.parse(result.json())).toMatchObject({ items: [{ id: 'demo', users: 1 }], nextCursor: null });
    const events = await site.sql("SELECT * FROM audit_events WHERE actor_id = $1 AND action = 'source.list'", [person.userId]);
    expect(events).toHaveLength(1);
    expect(result.body + JSON.stringify(events)).not.toMatch(/synthetic-held-back|hidden\.invalid|7813/);
  });

  it.each(MODES)('refuses an account with no role in %s even with a grant', async (mode) => {
    const site = await install(mode);
    const person = await site.signIn(site.people.nogroup);
    if (mode === 'user_based') await site.sql('UPDATE users SET role = NULL WHERE id = $1', [person.userId]);
    const denied = await site.call(person, page);
    expect(denied.statusCode).toBe(403);
    expect(denied.body).not.toContain('demo');
  });

  it('keeps the signed-in emergency Administrator with no source grants on the empty page', async () => {
    const site = await install('sso', { breakGlass: true });
    const account = await site.makeBreakGlass('emergency.console');
    const session = await account.signIn();
    const withAccess = await site.call(session, page);
    expect(withAccess.json()).toMatchObject({ items: [{ id: 'demo', users: 1 }] });
    // The installer grants every source after sign-in. Exercise the empty case explicitly.
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [session.userId]);
    expect((await site.call(session, page)).json()).toEqual({ items: [], nextCursor: null });
  });

  it.each(MODES)('counts only current role holders on the caller’s granted page in %s', async (mode) => {
    const site = await install(mode);
    const admin = await site.signIn(site.people.first);
    const other = await site.signIn(site.people.second);
    const access = async () => {
      const answer = await site.call(admin, page);
      expect(answer.statusCode).toBe(200);
      return answer.json<{ items: readonly { readonly users: number | null }[] }>().items[0]?.users;
    };
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    expect(await access()).toBe(2);
    if (mode === 'user_based') {
      await site.sql("UPDATE local_credentials SET locked_until = now() + interval '2 minutes' WHERE user_id = $1", [other.userId]);
      expect(await access()).toBe(2);
    }
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
    expect(await access()).toBe(1);
    await site.sql("UPDATE users SET status = 'active', role = NULL WHERE id = $1", [other.userId]);
    expect(await access()).toBe(1);
    await site.sql("UPDATE users SET role = 'viewer' WHERE id = $1", [other.userId]);
    expect(await access()).toBe(2);
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [other.userId]);
    expect(await access()).toBe(1);
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [admin.userId]);
    expect(await access()).toBeUndefined();
  });

  it.each(MODES)('checks the current role and grants in %s, even when asked directly', async (mode) => {
    const site = await install(mode);
    const person = await site.signIn(site.people.first);
    expect((await site.call(person, page)).statusCode).toBe(403);
    const role = (name: string) => site.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, name]);
    await role('administrator');
    const response = await site.call(person, page);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const written = await site.sql("SELECT action, source_id FROM audit_events WHERE action = 'source.list' AND actor_id = $1", [person.userId]);
    expect(written).toEqual([{ action: 'source.list', source_id: null }]);
    const body = response.json<{ items: readonly Record<string, unknown>[]; nextCursor: string | null }>();
    expect(body).toMatchObject({ items: [{ id: 'demo' }], nextCursor: null });
    expect(Object.keys(body.items[0] ?? {}).sort()).toEqual(['alias', 'connection', 'id', 'identity', 'lastCheck', 'limits', 'mappingSummary', 'secretReference', 'state', 'synthetic', 'users']);
    expect((await site.call(person, { ...page, url: page.url + '?sourceId=hidden' })).statusCode).toBe(400);
    expect((await site.call(person, { ...page, url: page.url + '?cursor=bad' })).statusCode).toBe(409);

    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [person.userId]);
    expect((await site.call(person, page)).json()).toEqual({ items: [], nextCursor: null });
    await role('viewer');
    expect((await site.call(person, page)).statusCode).toBe(403);
  });
});
