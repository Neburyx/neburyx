import { adminTeamMembersResponseSchema, adminTeamSavedSchema, adminTeamsResponseSchema, type AdminTeamsResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { held, inTurn } from '../testing/held-row.js';
import { MODES, useInstallations, type Session } from '../testing/installation.js';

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

describe('making, renaming and deleting a team', () => {
  const save = (site: Site, person: Session, method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) => site.call(person, { method, url, payload });
  const make = (site: Site, person: Session, name: string) => save(site, person, 'POST', '/v1/admin/teams', { name });
  const rename = (site: Site, person: Session, id: string, name: string, expectedVersion: number) => save(site, person, 'PUT', `/v1/admin/teams/${id}`, { name, expectedVersion });
  const remove = (site: Site, person: Session, id: string, version: number) => site.call(person, { method: 'DELETE', url: `/v1/admin/teams/${id}`, headers: { 'if-match': `"${version}"` } });
  const made = async (site: Site, person: Session, name: string): Promise<string> => {
    const answer = await make(site, person, name);
    expect(answer.statusCode, answer.body).toBe(200);
    return adminTeamSavedSchema.parse(answer.json()).id;
  };
  const failure = (answer: { statusCode: number; json: () => unknown }) => {
    const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
    return [answer.statusCode, error.code, error.details?.reason];
  };
  const stored = (site: Site) => site.sql('SELECT name, version, origin, created_at IS NOT NULL AS dated FROM teams ORDER BY name');
  const events = (site: Site) => site.sql("SELECT action, resource_ref, detail FROM audit_events WHERE action IN ('team.create', 'team.rename', 'team.delete') ORDER BY at, id");
  const started = async () => {
    const site = await install('user_based');
    const { person } = await administrator(site);
    return { site, person };
  };

  it('stores each change with its event, which holds no name', async () => {
    const { site, person } = await started();
    const id = await made(site, person, '  Fraud Ops ');
    expect(await stored(site)).toEqual([{ name: 'Fraud Ops', version: 1, origin: 'local', dated: true }]);
    expect((await read(site, person)).items[0]).toMatchObject({ id, name: 'Fraud Ops', memberCount: 0, version: 1 });

    const renamed = await rename(site, person, id, 'Fraud operations', 1);
    expect([renamed.statusCode, renamed.json()]).toEqual([200, { id, version: 2 }]);
    expect((await rename(site, person, id, 'Fraud operations', 2)).json()).toEqual({ id, version: 2 });

    await site.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [id, person.userId]);
    const before = await site.sql('SELECT role, status, account_version FROM users WHERE id = $1', [person.userId]);
    const removed = await remove(site, person, id, 2);
    expect(removed.statusCode, removed.body).toBe(204);
    expect(await stored(site)).toEqual([]);
    expect(await site.sql('SELECT 1 FROM team_members')).toEqual([]);
    expect(await site.sql('SELECT role, status, account_version FROM users WHERE id = $1', [person.userId])).toEqual(before);

    const written = await events(site);
    expect(written).toEqual([
      { action: 'team.create', resource_ref: id, detail: { teamChange: { version: 1 } } },
      { action: 'team.rename', resource_ref: id, detail: { teamChange: { version: 2 } } },
      { action: 'team.delete', resource_ref: id, detail: { teamChange: { version: 2, removed: 1 } } },
    ]);
  });

  it('refuses a name already used, a version behind, an unknown team and a malformed request, changing nothing', async () => {
    const { site, person } = await started();
    const id = await made(site, person, 'Fraud Ops');
    await made(site, person, 'Claims');
    expect(failure(await make(site, person, 'fraud ops'))).toEqual([409, 'CONFLICT', 'team-name-in-use']);
    expect(failure(await rename(site, person, id, 'CLAIMS', 1))).toEqual([409, 'CONFLICT', 'team-name-in-use']);
    expect(failure(await rename(site, person, id, 'Other', 2))).toEqual([409, 'CONFLICT', 'stale-version']);
    expect(failure(await remove(site, person, id, 2))).toEqual([409, 'CONFLICT', 'stale-version']);
    expect(failure(await rename(site, person, team(9), 'Other', 1))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(failure(await remove(site, person, 'not-an-id', 1))).toEqual([404, 'NOT_FOUND', undefined]);
    for (const name of ['', '   ', 'x'.repeat(101), 'a\u0000b', 'a\nb']) expect(failure(await make(site, person, name)), JSON.stringify(name)).toEqual([400, 'INVALID_REQUEST', undefined]);
    expect(failure(await site.call(person, { method: 'DELETE', url: `/v1/admin/teams/${id}` }))).toEqual([400, 'INVALID_REQUEST', undefined]);
    expect((await stored(site)).map(({ name, version }) => [name, version])).toEqual([['Claims', 1], ['Fraud Ops', 1]]);
    expect(await events(site)).toHaveLength(2);
  });

  it('lets a team change the case of its own name', async () => {
    const { site, person } = await started();
    const id = await made(site, person, 'fraud ops');
    expect((await rename(site, person, id, 'Fraud Ops', 1)).json()).toEqual({ id, version: 2 });
  });

  it('is not there under single sign-on, and is refused to anyone else', async () => {
    const sso = await install('sso');
    const { person: provider } = await administrator(sso);
    await sso.sql('INSERT INTO teams (id, origin, external_group_id, name) VALUES ($1, $2, $3, $4)', [team(1), 'sso', 'group-1', 'Team 1']);
    for (const answer of [await make(sso, provider, 'Mine'), await rename(sso, provider, team(1), 'Mine', 1), await remove(sso, provider, team(1), 1)]) expect(failure(answer)).toEqual([404, 'NOT_FOUND', undefined]);
    expect((await stored(sso)).map(({ name }) => name)).toEqual(['Team 1']);

    const { site, person } = await started();
    await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [person.userId]);
    expect((await make(site, person, 'Mine')).statusCode).toBe(403);
    expect((await site.call(undefined, { method: 'POST', url: '/v1/admin/teams', payload: { name: 'Mine' } })).statusCode).toBe(401);
    expect(await stored(site)).toEqual([]);
  });

  it.each([
    ['demoted', "UPDATE users SET role = 'viewer' WHERE id = $1", [409, 'CONFLICT', 'read-access-changed'], 403],
    ['disabled', "UPDATE users SET status = 'disabled' WHERE id = $1", [401, 'UNAUTHENTICATED', undefined], 401],
    ['signed out', 'UPDATE sessions SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE)', [401, 'UNAUTHENTICATED', undefined], 401],
  ] as const)('looks at the caller again under the lock, and changes nothing for one %s while the change waited', async (_what, change, refused, next) => {
    const { site, person } = await started();
    const id = await made(site, person, 'Fraud Ops');
    const [answer] = await held(site, person.userId, 1, () => [rename(site, person, id, 'Other', 1)], change);
    expect(answer && failure(answer)).toEqual(refused);
    expect((await stored(site)).map(({ name }) => name)).toEqual(['Fraud Ops']);
    expect(await events(site)).toHaveLength(1);
    expect((await make(site, person, 'Claims')).statusCode).toBe(next);
  });

  it('stores one of two changes made from the same version, and one of two teams of one name', async () => {
    const { site, person } = await started();
    const id = await made(site, person, 'Fraud Ops');
    const renames = await held(site, person.userId, 2, () => [rename(site, person, id, 'First', 1), rename(site, person, id, 'Second', 1)]);
    expect(renames.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    const gone = await held(site, person.userId, 2, () => [remove(site, person, id, 2), rename(site, person, id, 'Third', 2)]);
    expect([[204, 404], [409, 200]]).toContainEqual(gone.map((answer) => answer.statusCode));
    const creates = await held(site, person.userId, 2, () => [make(site, person, 'Claims'), make(site, person, 'claims')]);
    expect(creates.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(creates.map((answer) => (answer.statusCode === 409 ? failure(answer)[2] : 'stored')).sort()).toEqual(['stored', 'team-name-in-use']);
  });

  it.each(['team.create', 'team.rename', 'team.delete'])('changes nothing when %s cannot be stored', async (action) => {
    const { site, person } = await started();
    const id = await made(site, person, 'Fraud Ops');
    await site.sql(`CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
    await site.sql('CREATE TRIGGER refuse_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_events()');
    const answer = action === 'team.create' ? await make(site, person, 'Claims') : action === 'team.rename' ? await rename(site, person, id, 'Claims', 1) : await remove(site, person, id, 1);
    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect((await stored(site)).map(({ name, version }) => [name, version])).toEqual([['Fraud Ops', 1]]);
  });
});

describe('adding and removing members', () => {
  const add = (site: Site, person: Session, id: string, userId: string, expectedVersion: number) => site.call(person, { method: 'POST', url: `/v1/admin/teams/${id}/members`, payload: { userId, expectedVersion } });
  const remove = (site: Site, person: Session, id: string, userId: string, version: number) => site.call(person, { method: 'DELETE', url: `/v1/admin/teams/${id}/members/${userId}`, headers: { 'if-match': `"${version}"` } });
  const failure = (answer: { statusCode: number; json: () => unknown }) => {
    const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
    return [answer.statusCode, error.code, error.details?.reason];
  };
  const members = async (site: Site, person: Session, id: string) => {
    const answer = await site.call(person, { method: 'GET', url: `/v1/admin/teams/${id}/members` });
    expect(answer.statusCode, answer.body).toBe(200);
    return adminTeamMembersResponseSchema.parse(answer.json());
  };
  const events = (site: Site) => site.sql("SELECT action, resource_ref, detail FROM audit_events WHERE action IN ('team.member.add', 'team.member.remove') ORDER BY at, id");
  const stored = (site: Site) => site.sql('SELECT t.id, t.version, count(m.user_id)::integer AS held FROM teams t LEFT JOIN team_members m ON m.team_id = t.id GROUP BY t.id ORDER BY t.id');
  const disable = async (site: Site, admin: Session, userId: string, verb: 'disable' | 'enable') => {
    const [row] = await site.sql('SELECT account_version FROM users WHERE id = $1', [userId]);
    return site.call(admin, { method: 'POST', url: `/v1/admin/users/${userId}/${verb}`, payload: { expectedVersion: Number(row?.['account_version']) } });
  };
  /** An Administrator, a second person, and one team or two made through the application. */
  const started = async () => {
    const site = await install('user_based');
    const { person: admin } = await administrator(site);
    const other = await site.signIn(site.people.second);
    await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [other.userId]);
    const make = async (name: string) => {
      const answer = await site.call(admin, { method: 'POST', url: '/v1/admin/teams', payload: { name } });
      expect(answer.statusCode, answer.body).toBe(200);
      return adminTeamSavedSchema.parse(answer.json()).id;
    };
    return { site, admin, other, make, id: await make('Fraud Ops') };
  };

  it('adds and removes a person, raising the version, with an event that holds their id and no name', async () => {
    const { site, admin, other, id } = await started();
    const added = await add(site, admin, id, other.userId, 1);
    expect([added.statusCode, added.json()]).toEqual([200, { id, version: 2 }]);
    expect(await members(site, admin, id)).toMatchObject({ version: 2, total: { value: 1 }, items: [{ id: other.userId }] });
    expect((await add(site, admin, id, other.userId, 2)).json()).toEqual({ id, version: 2 });

    const removed = await remove(site, admin, id, other.userId, 2);
    expect(removed.statusCode, removed.body).toBe(204);
    expect((await remove(site, admin, id, other.userId, 3)).statusCode).toBe(204);
    expect(await stored(site)).toEqual([{ id, version: 3, held: 0 }]);
    expect(await events(site)).toEqual([
      { action: 'team.member.add', resource_ref: id, detail: { teamChange: { version: 2, personId: other.userId } } },
      { action: 'team.member.remove', resource_ref: id, detail: { teamChange: { version: 3, personId: other.userId } } },
    ]);
  });

  it('keeps a disabled member, who can be removed, and adds nobody who is disabled, unlisted or unknown', async () => {
    const { site, admin, other, id, make } = await started();
    expect((await add(site, admin, id, other.userId, 1)).statusCode).toBe(200);
    expect((await disable(site, admin, other.userId, 'disable')).statusCode).toBe(200);
    expect(await members(site, admin, id)).toMatchObject({ total: { value: 1 }, items: [{ id: other.userId, status: 'disabled' }] });
    expect((await disable(site, admin, other.userId, 'enable')).statusCode).toBe(200);
    expect(await members(site, admin, id)).toMatchObject({ version: 2, items: [{ id: other.userId, status: 'active' }] });

    expect((await disable(site, admin, other.userId, 'disable')).statusCode).toBe(200);
    const second = await make('Claims');
    expect(failure(await add(site, admin, second, other.userId, 1))).toEqual([409, 'CONFLICT', 'person-not-eligible']);
    expect((await remove(site, admin, id, other.userId, 2)).statusCode).toBe(204);

    const insert = (n: number, issuer: string, emergency: boolean) => site.sql("INSERT INTO users (id, issuer, subject, display_name, role, status, break_glass) VALUES ($1, $2, $3, $4, 'administrator', 'active', $5)", [account(n), issuer, `member-${n}`, `Member ${n}`, emergency]);
    await insert(1, 'local', true);
    await insert(2, 'https://another-provider.example', false);
    const [workspace] = await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'");
    for (const person of [account(1), account(2), String(workspace?.['id'])]) {
      expect(failure(await add(site, admin, second, person, 1))).toEqual([409, 'CONFLICT', 'person-not-eligible']);
      expect((await remove(site, admin, second, person, 1)).statusCode).toBe(204);
    }
    expect(failure(await add(site, admin, second, account(9), 1))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(failure(await remove(site, admin, second, account(9), 1))).toEqual([404, 'NOT_FOUND', undefined]);
    expect((await stored(site)).map(({ version, held: count }) => [version, count])).toEqual([[3, 0], [1, 0]]);
    expect(await events(site)).toHaveLength(2);
  });

  it('refuses a version behind, an unknown team, a malformed request and anyone who may not, changing nothing', async () => {
    const { site, admin, other, id } = await started();
    expect(failure(await add(site, admin, id, other.userId, 2))).toEqual([409, 'CONFLICT', 'stale-version']);
    expect(failure(await remove(site, admin, id, other.userId, 2))).toEqual([409, 'CONFLICT', 'stale-version']);
    expect(failure(await add(site, admin, team(9), other.userId, 1))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(failure(await add(site, admin, 'not-an-id', other.userId, 1))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(failure(await add(site, admin, id, 'not-an-id', 1))).toEqual([400, 'INVALID_REQUEST', undefined]);
    expect(failure(await remove(site, admin, id, 'not-an-id', 1))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(failure(await site.call(admin, { method: 'DELETE', url: `/v1/admin/teams/${id}/members/${other.userId}` }))).toEqual([400, 'INVALID_REQUEST', undefined]);
    expect((await add(site, other, id, other.userId, 1)).statusCode).toBe(403);
    expect((await remove(site, other, id, other.userId, 1)).statusCode).toBe(403);
    expect(await stored(site)).toEqual([{ id, version: 1, held: 0 }]);
    expect(await events(site)).toEqual([]);

    const sso = await install('sso');
    const { person: provider } = await administrator(sso);
    await sso.sql('INSERT INTO teams (id, origin, external_group_id, name) VALUES ($1, $2, $3, $4)', [team(1), 'sso', 'group-1', 'Team 1']);
    for (const answer of [await add(sso, provider, team(1), provider.userId, 1), await remove(sso, provider, team(1), provider.userId, 1)]) expect(failure(answer)).toEqual([404, 'NOT_FOUND', undefined]);
    expect(await sso.sql('SELECT 1 FROM team_members')).toEqual([]);
  });

  it('stores one of two changes made from the same version, and lets crossed changes by two Administrators finish', async () => {
    const { site, admin, other, id, make } = await started();
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    const same = await held(site, other.userId, 2, () => [add(site, admin, id, other.userId, 1), add(site, admin, id, admin.userId, 1)]);
    expect(same.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);

    const first = await make('Claims');
    const second = await make('Intake');
    for (const heldRow of [admin.userId, other.userId]) {
      const crossed = await held(site, heldRow, 2, () => [add(site, admin, first, other.userId, 1), add(site, other, second, admin.userId, 1)]);
      expect(crossed.map((answer) => answer.statusCode)).toEqual([200, 200]);
      await site.sql('DELETE FROM team_members WHERE team_id IN ($1, $2)', [first, second]);
      await site.sql('UPDATE teams SET version = 1 WHERE id IN ($1, $2)', [first, second]);
    }
  });

  it.each(['the add', 'the disable'])('either refuses the add or disables a member, where %s of the same person is first', async (first) => {
    const { site, admin, other, id } = await started();
    const adding = () => add(site, admin, id, other.userId, 1);
    const disabling = () => disable(site, admin, other.userId, 'disable');
    const hold = { text: 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', values: [other.userId] };
    const answers = await inTurn(site, hold, first === 'the add' ? [adding, disabling] : [disabling, adding]);
    const [added, disabled] = first === 'the add' ? answers : [answers[1], answers[0]];
    expect(disabled?.statusCode, disabled?.body).toBe(200);
    if (first === 'the add') expect(added?.statusCode, added?.body).toBe(200);
    else expect(added && failure(added)).toEqual([409, 'CONFLICT', 'person-not-eligible']);
    expect(await stored(site)).toEqual([{ id, version: first === 'the add' ? 2 : 1, held: first === 'the add' ? 1 : 0 }]);
  });

  it.each([
    ['demoted', "UPDATE users SET role = 'viewer' WHERE id = $1", [409, 'CONFLICT', 'read-access-changed'], 403],
    ['disabled', "UPDATE users SET status = 'disabled' WHERE id = $1", [401, 'UNAUTHENTICATED', undefined], 401],
    ['signed out', 'UPDATE sessions SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE id = $1 FOR NO KEY UPDATE)', [401, 'UNAUTHENTICATED', undefined], 401],
  ] as const)('changes no member for a caller %s while the change waited', async (_what, change, refused, next) => {
    const { site, admin, other, id } = await started();
    const [answer] = await held(site, admin.userId, 1, () => [add(site, admin, id, other.userId, 1)], change);
    expect(answer && failure(answer)).toEqual(refused);
    expect(await stored(site)).toEqual([{ id, version: 1, held: 0 }]);
    expect(await events(site)).toEqual([]);
    expect((await add(site, admin, id, other.userId, 1)).statusCode).toBe(next);
  });

  it.each(['team.member.add', 'team.member.remove'])('changes no member when %s cannot be stored', async (action) => {
    const { site, admin, other, id } = await started();
    const held = action === 'team.member.remove' ? 1 : 0;
    if (held === 1) expect((await add(site, admin, id, other.userId, 1)).statusCode).toBe(200);
    await site.sql(`CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = '${action}' THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
    await site.sql('CREATE TRIGGER refuse_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_events()');
    const answer = held === 1 ? await remove(site, admin, id, other.userId, 2) : await add(site, admin, id, other.userId, 1);
    expect(failure(answer)).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await stored(site)).toEqual([{ id, version: held + 1, held }]);
  });
});

describe('a team and what a person may read', () => {
  it('gives a person nothing to search through a team, whatever is done to the team', async () => {
    const site = await install('user_based');
    const { person: admin } = await administrator(site);
    const granted = await site.signIn(site.people.second);
    const without = await site.signIn(site.people.nogroup);
    await site.sql("UPDATE users SET role = 'investigator' WHERE id = ANY ($1::uuid[])", [[granted.userId, without.userId]]);
    // signing in here grants every source: this person holds none
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [without.userId]);

    const body = (answer: { statusCode: number; body: string; json: () => unknown }) => {
      const read = answer.json() as { error?: { traceId?: string } };
      delete read.error?.traceId;
      return [answer.statusCode, read];
    };
    const seen = async () => {
      const reads = [];
      for (const person of [admin, granted, without]) {
        for (const url of ['/v1/me', '/v1/sources']) reads.push(body(await site.call(person, { method: 'GET', url })));
      }
      reads.push(body(await site.call(without, { method: 'POST', url: '/v1/search/entities', payload: { sourceId: 'demo', text: 'W-1' } })));
      return {
        grants: await site.sql('SELECT * FROM source_grants ORDER BY user_id, source_id'),
        people: await site.sql('SELECT id, role, status, grants_version, account_version FROM users ORDER BY id'),
        reads,
      };
    };
    const before = await seen();
    expect(before.reads.at(-1)?.[0]).not.toBe(200);

    let id = '';
    let version = 0;
    const done = async (step: string, sent: Parameters<Site['call']>[1]) => {
      const answer = await site.call(admin, sent);
      expect(answer.statusCode, `${step}: ${answer.body}`).toBeLessThan(300);
      if (answer.body !== '') ({ id, version } = adminTeamSavedSchema.parse(answer.json()));
      else version += 1;
      expect(await seen(), `what a person may read after ${step}`).toEqual(before);
    };
    const add = (step: string, userId: string) => done(step, { method: 'POST', url: `/v1/admin/teams/${id}/members`, payload: { userId, expectedVersion: version } });
    const drop = (step: string, url: string) => done(step, { method: 'DELETE', url, headers: { 'if-match': `"${version}"` } });

    await done('the team is made', { method: 'POST', url: '/v1/admin/teams', payload: { name: 'Fraud Ops' } });
    await add('the person with a grant joins', granted.userId);
    await add('the person without a grant joins', without.userId);
    await add('an Administrator joins', admin.userId);
    await done('the team is renamed', { method: 'PUT', url: `/v1/admin/teams/${id}`, payload: { name: 'Claims', expectedVersion: version } });
    await drop('a person leaves', `/v1/admin/teams/${id}/members/${granted.userId}`);
    await add('the person comes back', granted.userId);
    await drop('the team is deleted', `/v1/admin/teams/${id}`);
  });
});

describe('two Administrators changing one team from the same version', () => {
  type Change = (id: string, userId: string) => Parameters<Site['call']>[1];
  const renameTo = (name: string): Change => (id) => ({ method: 'PUT', url: `/v1/admin/teams/${id}`, payload: { name, expectedVersion: 1 } });
  const deleted: Change = (id) => ({ method: 'DELETE', url: `/v1/admin/teams/${id}`, headers: { 'if-match': '"1"' } });
  const joined: Change = (id, userId) => ({ method: 'POST', url: `/v1/admin/teams/${id}/members`, payload: { userId, expectedVersion: 1 } });

  it.each([
    ['a rename and a rename', renameTo('First'), renameTo('Second'), [200, 409]],
    ['a rename and a delete', renameTo('First'), deleted, [200, 409]],
    ['an addition and a rename', joined, renameTo('Second'), [200, 409]],
  ] as const)('stores the first of %s and refuses the second', async (_what, one, two, statuses) => {
    const site = await install('user_based');
    const { person: admin } = await administrator(site);
    const other = await site.signIn(site.people.second);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [other.userId]);
    const made = await site.call(admin, { method: 'POST', url: '/v1/admin/teams', payload: { name: 'Fraud Ops' } });
    const { id } = adminTeamSavedSchema.parse(made.json());

    // the two callers hold no row in common: only the team's own row can make the second see what the first stored
    const answers = await inTurn(site, { text: 'SELECT 1 FROM teams WHERE id = $1 FOR UPDATE', values: [id] }, [() => site.call(admin, one(id, other.userId)), () => site.call(other, two(id, other.userId))]);

    expect(answers.map((answer) => answer.statusCode)).toEqual(statuses);
    expect((answers[1]?.json() as { error: { details?: { reason?: string } } }).error.details?.reason).toBe('stale-version');
    expect(await site.sql('SELECT version FROM teams')).toEqual([{ version: 2 }]);
  });
});
