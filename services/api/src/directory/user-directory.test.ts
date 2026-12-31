import { rmSync } from 'node:fs';
import type { DirectoryAccount, ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { adminUsersResponseSchema } from '@neburyx/contracts';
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
const account = (n: number, name: string, over: Partial<DirectoryAccount> = {}): DirectoryAccount => ({ id: id(n), name, email: `p${n}@example.test`, role: 'investigator', status: 'active', lastActiveAt: null, signInName: null, locked: false, breakGlass: false, version: 1, grants: [], ...over });

const ADMIN: Principal = { ...LOCAL_IDENTITY.principal, id: id(900), role: 'administrator', grantsVersion: 1, grants: [] };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface World {
  /** The accounts in directory order; a test changes them between requests. */
  accounts: DirectoryAccount[];
  person: Principal | undefined;
  /** What the person is when they are looked at again before delivery. */
  again: Principal | undefined;
  auditDown: boolean;
  mode?: 'user_based' | 'sso' | 'none';
  now: number;
}

async function started(world: World) {
  const webRoot = makeWebRoot();
  const calls: unknown[] = [];
  const events: unknown[] = [];
  const directory: NonNullable<ProfileExtension['userDirectory']> = async (request) => {
    calls.push(request);
    const at = request.after === undefined ? 0 : world.accounts.findIndex((each) => each.id === request.after) + 1;
    const anchorName = request.after === undefined ? undefined : world.accounts[at - 1]?.name;
    return { mode: 'user_based', total: world.accounts.length, accounts: request.after !== undefined && anchorName === undefined ? [] : world.accounts.slice(at, at + request.limit), ...(anchorName === undefined ? {} : { anchorName }) };
  };
  const guard = sessionGuard();
  const seams = communitySeams();
  const person = async () => world.person;
  const app = await buildApp({
    server: guard.server,
    identity: { ...guard.identity, userDirectory: directory },
    store: memoryStoreWith({ sources: [{ id: 'demo', alias: 'fincrime', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }, { id: 'removed', alias: 'gone', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }] }),
    mapping: hiddenMapping(undefined, world.mode === 'none' ? undefined : { mode: world.mode ?? 'user_based' }),
    webRoot,
    logger: createLogger({ write: () => undefined }),
    cursors: createCursorCodec({ key: Buffer.alloc(32, 7), clock: () => world.now }),
    seams: {
      ...seams,
      policy: createRolePolicy(),
      principals: { resolve: person, current: person, again: async () => world.again ?? world.person },
      audit: { record: async (event) => { events.push(event); } },
      readAudit: { record: async (event) => { if (world.auditDown) throw new Error('store is down'); events.push(event); } },
    },
  });
  closers.push(async () => { await app.close(); rmSync(webRoot, { recursive: true, force: true }); });
  const get = (query = '') => app.inject({ method: 'GET', url: `/v1/admin/users${query}`, headers: { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
  return { get, calls, events };
}

const world = (over: Partial<World> = {}): World => ({ accounts: [account(1, 'Avery Quinn'), account(2, 'Maya Chen', { email: null, role: null, status: 'disabled' }), account(3, 'Maya Chen')], person: ADMIN, again: undefined, auditDown: false, now: 1_000_000, ...over });

describe('the user directory', () => {
  it('answers a signed-in Administrator with the accounts, their exact number and one event that names no one', async () => {
    const { get, events } = await started(world());
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    const page = adminUsersResponseSchema.parse(answer.json());
    expect(page.items.map(({ id: each }) => each)).toEqual([id(1), id(2), id(3)]);
    expect(page.items[1]).toEqual({ id: id(2), name: 'Maya Chen', email: null, role: null, status: 'disabled', lastActiveAt: null, signInName: null, locked: false, breakGlass: false, version: 1, sources: [] });
    expect(page).toMatchObject({ mode: 'user_based', total: { value: 3, quality: 'exact', scope: 'users' }, nextCursor: null });
    expect(events).toEqual([{ actorId: ADMIN.id, actorRole: 'administrator', action: 'user.list', result: 'success', traceId: expect.any(String) }]);
  });

  it('asks for 25 accounts and one more when no limit is given, and follows its own cursor', async () => {
    const { get, calls } = await started(world());
    await get();
    expect(calls).toEqual([{ after: undefined, limit: 26, readable: [] }]);
    const first = adminUsersResponseSchema.parse((await get('?limit=2')).json());
    expect(first.items).toHaveLength(2);
    const second = adminUsersResponseSchema.parse((await get(`?limit=2&cursor=${first.nextCursor}`)).json());
    expect(second.items.map(({ id: each }) => each)).toEqual([id(3)]);
    expect(second.nextCursor).toBeNull();
    expect(calls.at(-1)).toEqual({ after: id(2), limit: 3, readable: [] });
    expect(Buffer.from((first.nextCursor ?? '').split('.')[0] ?? '', 'base64url').toString()).not.toMatch(/Maya|Avery|example/);
  });

  it.each([
    ['Investigator', { person: { ...ADMIN, role: 'investigator' as const } }, 403],
    ['Viewer', { person: { ...ADMIN, role: 'viewer' as const } }, 403],
    ['a person with no role', { person: { ...ADMIN, role: undefined as unknown as Principal['role'] } }, 403],
    ['the local workspace with no sign-in mode', { mode: 'none' as const, person: { ...ADMIN, grantsVersion: undefined } }, 403],
    ['no session', { person: undefined }, 401],
  ])('refuses %s before any account is read, the query unparsed', async (_name, over, status) => {
    const { get, calls, events } = await started(world(over));
    const answer = await get('?limit=not-a-number');
    expect(answer.statusCode, answer.body).toBe(status);
    expect(calls).toEqual([]);
    expect(answer.body).not.toContain('items');
    if (status === 403) expect(events).toMatchObject([{ action: 'access.denied', result: 'denied' }]);
  });

  it('withholds the page when the person has changed before it is delivered', async () => {
    const { get } = await started(world({ again: { ...ADMIN, grantsVersion: 2 } }));
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).not.toMatch(/items|Maya/);
  });

  it('releases no account when the event cannot be written', async () => {
    const { get } = await started(world({ auditDown: true }));
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(answer.body).not.toMatch(/items|Maya|total/);
  });

  it.each(['?limit=0', '?limit=-1', '?limit=x', '?limit=1.5', '?limit=', '?sort=name', '?cursor='])('refuses %s as an invalid request', async (query) => {
    const { get, calls } = await started(world());
    expect((await get(query)).json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(calls).toEqual([]);
  });

  it('refuses a limit above 100 and names it', async () => {
    const { get, calls } = await started(world());
    const answer = await get('?limit=101');
    expect(answer.json()).toMatchObject({ error: { code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 100 } } });
    expect(calls).toEqual([]);
    expect((await get('?limit=100')).statusCode).toBe(200);
  });

  it.each([
    ['tampered', (cursor: string) => `${cursor.slice(0, -2)}${cursor.endsWith('AA') ? 'BB' : 'AA'}`, () => {}],
    ['not one of its own', () => 'not-a-cursor', () => {}],
    ['expired', (cursor: string) => cursor, (w: World) => { w.now += 31 * 60_000; }],
    ['from before the person changed', (cursor: string) => cursor, (w: World) => { w.person = { ...ADMIN, grantsVersion: 2 }; }],
    ['another person’s', (cursor: string) => cursor, (w: World) => { w.person = { ...ADMIN, id: id(901) }; }],
    ['one whose last account was renamed', (cursor: string) => cursor, (w: World) => { w.accounts[0] = account(1, 'Zed Renamed'); }],
    ['one whose last account is no longer listed', (cursor: string) => cursor, (w: World) => { w.accounts.splice(0, 1); }],
  ])('refuses a cursor that is %s', async (_name, altered, change) => {
    const held = world();
    const { get } = await started(held);
    const first = adminUsersResponseSchema.parse((await get('?limit=1')).json());
    change(held);
    const answer = await get(`?limit=1&cursor=${altered(first.nextCursor ?? '')}`);
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
    expect(answer.body).not.toContain('items');
  });

  const GRANTED: Principal = { ...ADMIN, grants: [{ sourceId: 'demo', viewSensitive: false }] };
  const holding = (...sourceIds: string[]) => [account(1, 'Avery Quinn', { grants: sourceIds.map((sourceId) => ({ sourceId, viewSensitive: sourceId === 'demo' })) }), account(2, 'Maya Chen', { grants: [] })];

  it('names the sources the caller can read, with their grant, and asks the store for those only', async () => {
    const { get, calls } = await started(world({ person: GRANTED, accounts: holding('demo', 'removed', 'other') }));
    const page = adminUsersResponseSchema.parse((await get()).json());
    expect(page.items.map((user) => user.sources)).toEqual([[{ sourceId: 'demo', name: 'fincrime', viewSensitive: true }], []]);
    expect(calls).toEqual([expect.objectContaining({ readable: ['demo'] })]);
  });

  it('answers a caller with no grant with every account and no source', async () => {
    const { get, calls } = await started(world({ person: ADMIN, accounts: holding('demo', 'other') }));
    const page = adminUsersResponseSchema.parse((await get()).json());
    expect(page.items).toHaveLength(2);
    expect(page.items.flatMap((user) => user.sources)).toEqual([]);
    expect(calls).toEqual([expect.objectContaining({ readable: [] })]);
    expect(JSON.stringify(page)).not.toMatch(/fincrime|demo|gone|removed|other/);
  });

  it('answers two directories that differ only in grants the caller cannot read identically, the cursor included', async () => {
    const held = world({ person: GRANTED, accounts: holding('demo') });
    const { get } = await started(held);
    const without = (await get('?limit=1')).body;
    held.accounts = holding('demo', 'removed', 'other');
    expect((await get('?limit=1')).body).toBe(without);
    expect(without).toMatch(/"nextCursor":"/);
  });

  it('ends a cursor when the caller’s own grants change between pages', async () => {
    const held = world({ person: GRANTED });
    const { get } = await started(held);
    const first = adminUsersResponseSchema.parse((await get('?limit=1')).json());
    held.person = ADMIN;
    const answer = await get(`?limit=1&cursor=${first.nextCursor}`);
    expect(answer.statusCode).toBe(409);
    expect(answer.json().error.code).toBe('CURSOR_INVALIDATED');
  });

  it.each([
    ['grants', { grantsVersion: 2 }],
    ['role', { role: 'viewer' as const }],
  ])('withholds accounts and sources when the caller’s %s change between the read and delivery', async (_what, change) => {
    const { get } = await started(world({ person: GRANTED, again: { ...GRANTED, ...change }, accounts: holding('demo') }));
    const answer = await get();
    expect(answer.statusCode).not.toBe(200);
    expect(answer.body).not.toMatch(/Avery|fincrime/);
  });
});
