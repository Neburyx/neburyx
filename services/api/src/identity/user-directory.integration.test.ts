import { adminUsersResponseSchema, type AdminUsersResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { baseSource } from '../testing/mapping.js';
import { MODES, useInstallations } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const page = (query = '') => ({ method: 'GET', url: `/v1/admin/users${query}` }) as const;

describe('the user directory', () => {
  it.each(MODES)('lists the accounts of %s only, by name, and pages through them with one total', async (mode) => {
    const site = await install(mode);
    const person = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'administrator', display_name = 'Nadia Same' WHERE id = $1", [person.userId]);
    const own = String((await site.sql('SELECT issuer FROM users WHERE id = $1', [person.userId]))[0]?.['issuer']);
    const add = (n: number, issuer: string, name: string) =>
      site.sql("INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, $2, $3, $4, 'viewer')", [`0192f000-0000-7000-8000-00000000010${n}`, issuer, `directory-${n}`, name]);
    await add(1, own, 'Nadia Same');
    await add(2, own, 'Aaron First');
    await add(3, 'https://another-provider.example', 'Never Listed');

    const read = async (query = ''): Promise<AdminUsersResponse> => {
      const answer = await site.call(person, page(query));
      expect(answer.statusCode, answer.body).toBe(200);
      return adminUsersResponseSchema.parse(answer.json());
    };
    const all = await read();
    expect(all.mode).toBe(mode);
    expect(all.items.map(({ name }) => name)).not.toContain('Never Listed');
    expect(all.items.map(({ name }) => name)).toEqual([...all.items.map(({ name }) => name)].sort((a, b) => a.localeCompare(b)));
    expect(all.total.value).toBe(all.items.length);
    expect(all.nextCursor).toBeNull();

    const walked: string[] = [];
    let cursor: string | null = null;
    do {
      const next: AdminUsersResponse = await read(`?limit=1${cursor === null ? '' : `&cursor=${cursor}`}`);
      expect(next.total.value).toBe(all.total.value);
      walked.push(...next.items.map(({ id }) => id));
      cursor = next.nextCursor;
    } while (cursor !== null);
    expect(walked).toEqual(all.items.map(({ id }) => id));
    const [counted] = await site.sql("SELECT COUNT(*)::integer AS count FROM audit_events WHERE action = 'user.list' AND actor_id = $1", [person.userId]);
    expect(counted).toEqual({ count: 1 + walked.length });
  });

  it('puts the emergency account last and lists it in sso', async () => {
    const site = await install('sso', { breakGlass: true });
    const account = await site.makeBreakGlass('emergency.console');
    const session = await account.signIn();
    await site.sql("UPDATE users SET display_name = 'Aaaa Emergency' WHERE id = $1", [session.userId]);
    const person = await site.signIn(site.people.second);
    const answer = adminUsersResponseSchema.parse((await site.call(session, page())).json());
    expect(answer.items.at(-1)?.id).toBe(session.userId);
    expect(answer.items.map(({ id }) => id)).toContain(person.userId);
  });

  it('names the grants on sources the caller reads and no other, with the sensitive flag', async () => {
    const site = await install('user_based');
    const person = await site.signIn(site.people.first);
    const other = await site.signIn(site.people.second);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    await site.sql("INSERT INTO sources (id, alias, connector, uri, database, secret_ref, synthetic, config_hash, identity_hash) SELECT 'retired', 'Retired', connector, uri, database, secret_ref, synthetic, config_hash, identity_hash FROM sources LIMIT 1");
    await site.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'retired', $1), ($2, 'retired', $1)", [person.userId, other.userId]);
    await site.sql('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1 AND source_id <> $2', [other.userId, 'retired']);
    const answer = adminUsersResponseSchema.parse((await site.call(person, page())).json());
    const row = answer.items.find(({ id }) => id === other.userId);
    expect(row?.sources.length).toBeGreaterThan(0);
    expect(row?.sources.every((source) => source.viewSensitive)).toBe(true);
    expect(JSON.stringify(answer)).not.toMatch(/retired|Retired/);
  });

  it('reads a live lock as locked, an expired one as not, a disabled account as disabled, and gives the last activity', async () => {
    const site = await install('user_based');
    const person = await site.signIn(site.people.first);
    const other = await site.signIn(site.people.second);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    const row = async (): Promise<AdminUsersResponse['items'][number] | undefined> => {
      const answer = await site.call(person, page());
      expect(answer.statusCode, answer.body).toBe(200);
      expect(answer.body).not.toMatch(/password|totp|secret|locked_until|lockedUntil|failed|subject/i);
      return adminUsersResponseSchema.parse(answer.json()).items.find(({ id }) => id === other.userId);
    };
    const set = (lock: string) => site.sql(`UPDATE local_credentials SET locked_until = ${lock} WHERE user_id = $1`, [other.userId]);
    await set("now() + interval '1 hour'");
    expect(await row()).toMatchObject({ status: 'active', locked: true });
    await set("now() - interval '1 second'");
    expect(await row()).toMatchObject({ status: 'active', locked: false });
    await set("now() + interval '1 hour'");
    await site.sql("UPDATE users SET status = 'disabled', last_active_at = '2026-10-30T10:18:00Z' WHERE id = $1", [other.userId]);
    expect(await row()).toMatchObject({ status: 'disabled', locked: false, lastActiveAt: '2026-10-30T10:18:00.000Z', breakGlass: false });
    await site.sql('UPDATE users SET last_active_at = NULL WHERE id = $1', [other.userId]);
    const never = await row();
    expect(never?.lastActiveAt).toBeNull();
    expect(never?.signInName).not.toBeNull();
  });

  it.each(MODES)('cannot be told apart, in %s, between a person with no grant and one whose grants the caller cannot read', async (mode) => {
    const hidden = 'synthetic-held-back';
    const site = await install(mode, { moreSources: [baseSource({ id: hidden, uri: 'neo4j+s://hidden.invalid:7813' })] });
    const person = await site.signIn(site.people.first);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    await site.sql('DELETE FROM source_grants WHERE source_id = $1', [hidden]);
    const own = String((await site.sql('SELECT issuer FROM users WHERE id = $1', [person.userId]))[0]?.['issuer']);
    const [none, only] = ['0192f000-0000-7000-8000-000000000201', '0192f000-0000-7000-8000-000000000202'];
    for (const id of [none, only]) await site.sql("INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, $2, $3, 'Twin', 'viewer')", [id, own, `twin-${id}`]);
    await site.sql('INSERT INTO source_grants (user_id, source_id, view_sensitive, granted_by) VALUES ($1, $2, true, $3), ($3, $2, true, $3)', [only, hidden, person.userId]);
    await site.sql('DELETE FROM source_grants WHERE source_id = $1 AND user_id = $2', [hidden, person.userId]);

    const answer = await site.call(person, page());
    expect(answer.statusCode, answer.body).toBe(200);
    const rows = adminUsersResponseSchema.parse(answer.json()).items;
    const twin = (id: string) => ({ ...rows.find((row) => row.id === id), id: undefined });
    expect(twin(only)).toEqual(twin(none));
    expect(twin(only).sources).toEqual([]);
    const events = await site.sql("SELECT * FROM audit_events WHERE action = 'user.list'");
    expect(answer.body + JSON.stringify(events)).not.toMatch(/synthetic-held-back|hidden\.invalid|grantsVersion|grants_version/);

    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [person.userId]);
    const without = await site.call(person, page());
    expect(without.statusCode, without.body).toBe(200);
    expect(adminUsersResponseSchema.parse(without.json()).items.map((row) => row.sources)).toEqual(rows.map(() => []));
  });

  it('counts no account of the other mode in either mode, nor the local workspace account', async () => {
    for (const mode of MODES) {
      const site = await install(mode);
      const person = await site.signIn(site.people.first);
      await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
      const other = mode === 'sso' ? 'local' : 'https://another-provider.example';
      await site.sql("INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('0192f000-0000-7000-8000-000000000301', $1, 'other-mode', 'Other Mode', 'viewer')", [other]);
      const workspace = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
      expect(workspace).toHaveLength(1);
      const answer = adminUsersResponseSchema.parse((await site.call(person, page())).json());
      expect(answer.items.map(({ id }) => id)).toEqual([person.userId]);
      expect(answer.total.value).toBe(1);
    }
  });

  it('reads grants, no role, no sign-in name, no lock and the emergency account in sso', async () => {
    const site = await install('sso', { breakGlass: true });
    const account = await site.makeBreakGlass('emergency.console');
    const session = await account.signIn();
    const person = await site.signIn(site.people.second);
    await site.sql('UPDATE users SET role = NULL WHERE id = $1', [person.userId]);
    await site.sql("UPDATE local_credentials SET locked_until = now() + interval '1 hour' WHERE user_id = $1", [session.userId]);
    const answer = await site.call(session, page());
    expect(answer.statusCode, answer.body).toBe(200);
    const { items } = adminUsersResponseSchema.parse(answer.json());
    expect(items.find(({ id }) => id === person.userId)).toMatchObject({ role: null, signInName: null, locked: false, breakGlass: false, sources: [{ sourceId: 'demo', viewSensitive: false }] });
    expect(items.at(-1)).toMatchObject({ id: session.userId, breakGlass: true, signInName: null, locked: false });
  });
});

