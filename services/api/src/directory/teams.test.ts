import { rmSync } from 'node:fs';
import { adminTeamMembersResponseSchema, adminTeamsResponseSchema, type AdminTeam, type AdminTeamMember, type ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createCursorCodec } from '../gate/cursor/codec.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';

const id = (n: number): string => `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const team = (n: number, name: string, over: Partial<AdminTeam> = {}): AdminTeam => ({ id: id(n), name, memberCount: n, version: 1, createdAt: '2026-08-12T00:00:00.000Z', syncedAt: null, ...over });

const member = (n: number, name: string): AdminTeamMember => ({ id: id(100 + n), name, email: null, signInName: `person-${n}`, role: 'viewer', status: 'active', locked: false, syncedAt: null });

const ADMIN: Principal = { ...LOCAL_IDENTITY.principal, id: id(900), role: 'administrator', grantsVersion: 1, grants: [] };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface World {
  /** The teams in list order; a test changes them between requests. */
  teams: AdminTeam[];
  /** The people of every listed team, in list order. */
  members: AdminTeamMember[];
  person: Principal | undefined;
  auditDown: boolean;
  mode?: 'user_based' | 'sso' | 'none';
  now: number;
}

async function started(world: World) {
  const webRoot = makeWebRoot();
  const calls: unknown[] = [];
  const events: unknown[] = [];
  const consoleTeams: NonNullable<ProfileExtension['consoleTeams']> = () => ({
    list: async (request) => {
      calls.push(request);
      const at = request.after === undefined ? 0 : world.teams.findIndex((each) => each.id === request.after) + 1;
      const anchorName = request.after === undefined ? undefined : world.teams[at - 1]?.name;
      return { mode: 'user_based', total: world.teams.length, teams: request.after !== undefined && anchorName === undefined ? [] : world.teams.slice(at, at + request.limit), ...(anchorName === undefined ? {} : { anchorName }) };
    },
    members: async (request) => {
      calls.push(request);
      if (!world.teams.some((each) => each.id === request.teamId)) return undefined;
      const at = request.after === undefined ? 0 : world.members.findIndex((each) => each.id === request.after) + 1;
      const anchorName = request.after === undefined ? undefined : world.members[at - 1]?.name;
      return { mode: 'user_based', version: 1, total: world.members.length, members: request.after !== undefined && anchorName === undefined ? [] : world.members.slice(at, at + request.limit), ...(anchorName === undefined ? {} : { anchorName }) };
    },
  });
  const guard = sessionGuard();
  const seams = communitySeams();
  const person = async () => world.person;
  const app = await buildApp({
    server: guard.server,
    identity: { ...guard.identity, consoleTeams },
    store: memoryStoreWith({ sources: [] }),
    mapping: hiddenMapping(undefined, world.mode === 'none' ? undefined : { mode: world.mode ?? 'user_based' }),
    webRoot,
    logger: createLogger({ write: () => undefined }),
    cursors: createCursorCodec({ key: Buffer.alloc(32, 7), clock: () => world.now }),
    seams: {
      ...seams,
      policy: createRolePolicy(),
      principals: { resolve: person, current: person, again: person },
      audit: { record: async (event) => { events.push(event); } },
      readAudit: { record: async (event) => { if (world.auditDown) throw new Error('store is down'); events.push(event); } },
    },
  });
  closers.push(async () => { await app.close(); rmSync(webRoot, { recursive: true, force: true }); });
  const get = (query = '') => app.inject({ method: 'GET', url: `/v1/admin/teams${query}`, headers: { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
  return { get, calls, events };
}

const world = (over: Partial<World> = {}): World => ({ members: [member(1, 'Avery Quinn'), member(2, 'Maya Chen'), member(3, 'Taylor Reed')], teams: [team(1, 'Claims review'), team(2, 'Fraud Ops', { createdAt: null }), team(3, 'SIU case team')], person: ADMIN, auditDown: false, now: 1_000_000, ...over });

describe('the list of teams', () => {
  it('answers a signed-in Administrator with the teams, their exact number and one event that names no team', async () => {
    const { get, events } = await started(world());
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    const page = adminTeamsResponseSchema.parse(answer.json());
    expect(page.items.map(({ name }) => name)).toEqual(['Claims review', 'Fraud Ops', 'SIU case team']);
    expect(page).toMatchObject({ mode: 'user_based', total: { value: 3, quality: 'exact', scope: 'teams' }, nextCursor: null });
    expect(events).toEqual([{ actorId: ADMIN.id, actorRole: 'administrator', action: 'team.list', result: 'success', traceId: expect.any(String) }]);
  });

  it('asks for 25 teams and one more when no limit is given, and follows its own cursor', async () => {
    const { get, calls } = await started(world());
    await get();
    expect(calls).toEqual([{ after: undefined, limit: 26 }]);
    const first = adminTeamsResponseSchema.parse((await get('?limit=2')).json());
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).not.toContain('Fraud');
    const rest = adminTeamsResponseSchema.parse((await get(`?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? '')}`)).json());
    expect(rest.items.map(({ id: each }) => each)).toEqual([id(3)]);
    expect(rest.nextCursor).toBeNull();
  });

  it.each([
    ['renamed', (teams: AdminTeam[]) => teams.map((each) => (each.id === id(2) ? { ...each, name: 'Zulu' } : each))],
    ['removed', (teams: AdminTeam[]) => teams.filter((each) => each.id !== id(2))],
  ])('invalidates a cursor whose last team was %s', async (_, change) => {
    const state = world();
    const { get } = await started(state);
    const first = adminTeamsResponseSchema.parse((await get('?limit=2')).json());
    state.teams = change(state.teams);
    expect((await get(`?cursor=${encodeURIComponent(first.nextCursor ?? '')}`)).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
  });

  it('refuses a cursor that was tampered with', async () => {
    const { get } = await started(world());
    expect((await get('?cursor=abc')).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
  });

  it('releases no team when the event cannot be written', async () => {
    const { get } = await started(world({ auditDown: true }));
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(answer.body).not.toMatch(/items|Fraud|total/);
  });

  it.each(['?limit=0', '?limit=x', '?sort=name', '?cursor='])('refuses %s as an invalid request', async (query) => {
    const { get, calls } = await started(world());
    expect((await get(query)).json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(calls).toEqual([]);
  });

  it('refuses a limit above 100 and names it', async () => {
    const { get, calls } = await started(world());
    expect((await get('?limit=101')).json()).toMatchObject({ error: { code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 100 } } });
    expect(calls).toEqual([]);
  });

  it.each([
    ['an Investigator', { person: { ...ADMIN, role: 'investigator' as const } }],
    ['a Viewer', { person: { ...ADMIN, role: 'viewer' as const } }],
    ['a deployment with no sign-in', { mode: 'none' as const, person: LOCAL_IDENTITY.principal }],
  ])('refuses %s and reads no team', async (_, over) => {
    const { get, calls } = await started(world(over));
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(403);
    expect(answer.body).not.toContain('Fraud');
    expect(calls).toEqual([]);
  });

  it('refuses a request with no session', async () => {
    const { get, calls } = await started(world({ person: undefined }));
    expect((await get()).statusCode).toBe(401);
    expect(calls).toEqual([]);
  });
});

describe('the people of a team', () => {
  const list = (team: string, query = '') => `/${team}/members${query}`;

  it('answers them with their exact number and one event that names the team by id alone', async () => {
    const { get, events } = await started(world());
    const answer = await get(list(id(2)));
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    const page = adminTeamMembersResponseSchema.parse(answer.json());
    expect(page.items.map(({ name }) => name)).toEqual(['Avery Quinn', 'Maya Chen', 'Taylor Reed']);
    expect(page).toMatchObject({ total: { value: 3, quality: 'exact', scope: 'members' }, nextCursor: null });
    expect(events).toEqual([{ actorId: ADMIN.id, actorRole: 'administrator', action: 'team.members.read', result: 'success', resourceType: 'team', resourceRef: id(2), traceId: expect.any(String) }]);
  });

  it('follows its own cursor, which is of one team and holds no name', async () => {
    const { get } = await started(world());
    const first = adminTeamMembersResponseSchema.parse((await get(list(id(2), '?limit=2'))).json());
    const cursor = encodeURIComponent(first.nextCursor ?? '');
    expect(first.nextCursor).not.toContain('Maya');
    expect(adminTeamMembersResponseSchema.parse((await get(list(id(2), `?cursor=${cursor}`))).json()).items.map(({ name }) => name)).toEqual(['Taylor Reed']);
    expect((await get(list(id(3), `?cursor=${cursor}`))).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
  });

  it.each([
    ['renamed', (members: AdminTeamMember[]) => members.map((each) => (each.id === id(102) ? { ...each, name: 'Zed' } : each))],
    ['taken out', (members: AdminTeamMember[]) => members.filter((each) => each.id !== id(102))],
  ])('invalidates a cursor whose last person was %s', async (_, change) => {
    const state = world();
    const { get } = await started(state);
    const first = adminTeamMembersResponseSchema.parse((await get(list(id(2), '?limit=2'))).json());
    state.members = change(state.members);
    expect((await get(list(id(2), `?cursor=${encodeURIComponent(first.nextCursor ?? '')}`))).json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
  });

  it.each([id(77), 'not-an-id'])('answers NOT_FOUND for the team %s and stores no event of a read', async (team) => {
    const { get, events } = await started(world());
    expect((await get(list(team))).json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(events).not.toContainEqual(expect.objectContaining({ action: 'team.members.read' }));
  });

  it('releases no member when the event cannot be written', async () => {
    const { get } = await started(world({ auditDown: true }));
    const answer = await get(list(id(2)));
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(answer.body).not.toMatch(/items|Avery|total/);
  });

  it('refuses a limit above 100 and reads nobody', async () => {
    const { get, calls } = await started(world());
    expect((await get(list(id(2), '?limit=101'))).json()).toMatchObject({ error: { code: 'QUERY_BUDGET_EXCEEDED' } });
    expect(calls).toEqual([]);
  });

  it('refuses a person who is not an Administrator and reads nobody', async () => {
    const { get, calls } = await started(world({ person: { ...ADMIN, role: 'viewer' } }));
    const answer = await get(list(id(2)));
    expect(answer.statusCode, answer.body).toBe(403);
    expect(answer.body).not.toContain('Avery');
    expect(calls).toEqual([]);
  });
});
