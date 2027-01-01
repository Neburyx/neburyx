import { adminTeamMembersResponseSchema, adminTeamsResponseSchema, type AdminTeamsResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { MODES, useInstallations } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const page = (query = '') => ({ method: 'GET', url: `/v1/admin/teams${query}` }) as const;
const team = (n: number) => `0192f000-0000-7000-8000-00000000050${n}`;
const account = (n: number) => `0192f000-0000-7000-8000-00000000060${n}`;

type Site = Awaited<ReturnType<typeof install>>;

async function administrator(site: Site) {
  const person = await site.signIn(site.people.first);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
  // the sign-in of the provider made teams of its groups: each test starts from none
  await site.sql('DELETE FROM teams');
  const own = String((await site.sql('SELECT issuer FROM users WHERE id = $1', [person.userId]))[0]?.['issuer']);
  return { person, own };
}

const read = async (site: Site, person: Awaited<ReturnType<Site['signIn']>>, query = ''): Promise<AdminTeamsResponse> => {
  const answer = await site.call(person, page(query));
  expect(answer.statusCode, answer.body).toBe(200);
  return adminTeamsResponseSchema.parse(answer.json());
};

describe('the list of teams', () => {
  it.each(MODES)('lists the teams of %s alone, by name, counting the members the Users page lists, disabled ones included', async (mode) => {
    const site = await install(mode);
    const { person, own } = await administrator(site);
    const sso = mode === 'sso';
    const make = (n: number, name: string, ofSso: boolean) =>
      site.sql('INSERT INTO teams (id, origin, external_group_id, name, synced_at, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [team(n), ofSso ? 'sso' : 'local', ofSso ? name : null, name, ofSso ? '2026-10-30T10:24:00Z' : null, !ofSso && n !== 2 ? '2026-08-12T09:00:00Z' : null]);
    await make(1, 'Beta', sso);
    await make(2, 'Alpha', sso);
    await make(3, 'Of the other mode', !sso);
    const add = async (n: number, issuer: string, status: string) => {
      await site.sql('INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, $2, $3, $4, $5, $6)', [account(n), issuer, `member-${n}`, `Member ${n}`, 'viewer', status]);
      await site.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [team(1), account(n)]);
    };
    await add(1, own, 'active');
    await add(2, own, 'disabled');
    await add(3, 'https://another-provider.example', 'active');
    const [workspace] = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
    await site.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [team(1), workspace?.['id']]);

    const all = await read(site, person);
    expect(all.mode).toBe(mode);
    expect(all.total.value).toBe(2);
    expect(all.items.map(({ name, memberCount }) => [name, memberCount])).toEqual([['Alpha', 0], ['Beta', 2]]);
    expect(all.items.map(({ createdAt }) => createdAt)).toEqual(sso ? [null, null] : [null, '2026-08-12T09:00:00.000Z']);
    expect(all.items.map(({ syncedAt }) => syncedAt)).toEqual(sso ? ['2026-10-30T10:24:00.000Z', '2026-10-30T10:24:00.000Z'] : [null, null]);

    const first = await read(site, person, '?limit=1');
    expect(first.items.map(({ id }) => id)).toEqual([team(2)]);
    const rest = await read(site, person, `?limit=1&cursor=${first.nextCursor}`);
    expect(rest.items.map(({ id }) => id)).toEqual([team(1)]);
    expect(rest.nextCursor).toBeNull();
    await site.sql("UPDATE teams SET name = 'Aardvark' WHERE id = $1", [team(2)]);
    expect((await site.call(person, page(`?limit=1&cursor=${first.nextCursor}`))).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });

    const events = await site.sql("SELECT * FROM audit_events WHERE action = 'team.list' AND actor_id = $1", [person.userId]);
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events)).not.toMatch(/Alpha|Beta|Aardvark/);
  });

  it.each(MODES)('answers no team, in %s, where there is none', async (mode) => {
    const site = await install(mode);
    const { person } = await administrator(site);
    expect(await read(site, person)).toMatchObject({ items: [], total: { value: 0 }, nextCursor: null });
  });

  it.each(MODES)('refuses, in %s, a person who is not an Administrator, one who lost the role and a request with no session', async (mode) => {
    const site = await install(mode);
    const { person } = await administrator(site);
    await read(site, person);
    for (const role of ['investigator', 'viewer']) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, role]);
      const refused = await site.call(person, page());
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.body).not.toContain('items');
    }
    expect((await site.call(undefined, page())).statusCode).toBe(401);
  });
});

describe('the people of a team', () => {
  it.each(MODES)('lists, in %s, the people its count covers, and no team of the other mode', async (mode) => {
    const site = await install(mode);
    const { person, own } = await administrator(site);
    const sso = mode === 'sso';
    const make = (n: number, ofSso: boolean) => site.sql('INSERT INTO teams (id, origin, external_group_id, name) VALUES ($1, $2, $3, $4)', [team(n), ofSso ? 'sso' : 'local', ofSso ? `group-${n}` : null, `Team ${n}`]);
    await make(1, sso);
    await make(3, !sso);
    const add = async (n: number, issuer: string, status: string) => {
      await site.sql('INSERT INTO users (id, issuer, subject, display_name, role, status) VALUES ($1, $2, $3, $4, $5, $6)', [account(n), issuer, `member-${n}`, `Member ${n}`, 'viewer', status]);
      await site.sql('INSERT INTO team_members (team_id, user_id, synced_at) VALUES ($1, $2, $3)', [team(1), account(n), sso ? '2026-10-30T10:24:00Z' : null]);
    };
    await add(2, own, 'disabled');
    await add(1, own, 'active');
    await add(3, 'https://another-provider.example', 'active');
    const [workspace] = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
    await site.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [team(1), workspace?.['id']]);

    const members = async (query = '', of = 1) => site.call(person, { method: 'GET', url: `/v1/admin/teams/${team(of)}/members${query}` });
    const answer = await members();
    expect(answer.statusCode, answer.body).toBe(200);
    const all = adminTeamMembersResponseSchema.parse(answer.json());
    expect(all.items.map(({ name, status }) => [name, status])).toEqual([['Member 1', 'active'], ['Member 2', 'disabled']]);
    expect(all.total.value).toBe((await read(site, person)).items[0]?.memberCount);
    expect(all.items.map(({ syncedAt }) => syncedAt)).toEqual(sso ? ['2026-10-30T10:24:00.000Z', '2026-10-30T10:24:00.000Z'] : [null, null]);

    const first = adminTeamMembersResponseSchema.parse((await members('?limit=1')).json());
    const rest = adminTeamMembersResponseSchema.parse((await members(`?limit=1&cursor=${first.nextCursor}`)).json());
    expect(rest.items.map(({ id }) => id)).toEqual([account(2)]);
    await site.sql('DELETE FROM team_members WHERE user_id = $1', [account(1)]);
    expect((await members(`?limit=1&cursor=${first.nextCursor}`)).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });

    expect((await members('', 3)).statusCode).toBe(404);
    const events = await site.sql("SELECT * FROM audit_events WHERE action = 'team.members.read' AND actor_id = $1", [person.userId]);
    expect(events).toHaveLength(3);
    expect(events.map((event) => event['resource_ref'])).toEqual([team(1), team(1), team(1)]);
    expect(JSON.stringify(events)).not.toMatch(/Member|Team 1|group-1/);

    await site.sql("UPDATE users SET role = 'viewer' WHERE id = $1", [person.userId]);
    expect((await members()).statusCode).toBe(403);
    expect((await site.call(undefined, { method: 'GET', url: `/v1/admin/teams/${team(1)}/members` })).statusCode).toBe(401);
  });
});
