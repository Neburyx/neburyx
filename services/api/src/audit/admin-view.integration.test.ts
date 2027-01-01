import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ANONYMOUS_ACTOR_ID, SYSTEM_ACTOR_ID, type AdminAuditResponse } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countTrail, listTrailChoices, listTrailEvents, listTrailMonths, liveInvestigations } from '../db/audit-view-repository.js';
import { createCursorCodec } from '../gate/cursor/codec.js';
import type { AuditEvent, Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { createAuditView, type AuditViewCall } from './admin-view.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const uid = (n: number): string => `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const ADMIN = uid(1);
const OTHER = uid(2);
const LIVE = uid(101);
const DELETED = uid(102);
const ELSEWHERE = uid(103);
const UNKNOWN = uid(199);
const TODAY = new Date().toISOString().slice(0, 10);

const base = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7687' }, { mode: 'user_based' });
const [demo] = base.sources;
if (demo === undefined) throw new Error('missing synthetic source');
// `demo` is granted and `ungranted` is not; `gone` is not configured
const mapping = { ...base, sources: [demo, { ...demo, id: 'second' }, { ...demo, id: 'ungranted' }] };

const person = (grants: readonly string[], grantsVersion = 1): Principal => ({ ...LOCAL_IDENTITY.principal, id: ADMIN, role: 'administrator', grantsVersion, grants: grants.map((sourceId) => ({ sourceId, viewSensitive: false })) });
const ADMINISTRATOR = person(['demo', 'second']);

let postgres: TestPostgres;
let database: TestDatabase;
let pool: pg.Pool;
let next = 1000;

interface Seed {
  readonly id?: string;
  readonly at?: string;
  readonly actorId?: string;
  readonly actorRole?: string | null;
  readonly action?: string;
  readonly result?: string;
  readonly source?: string | null;
  readonly investigation?: string | null;
  readonly resourceType?: string | null;
  readonly resourceRef?: string | null;
  readonly detail?: unknown;
}

async function seed(event: Seed): Promise<string> {
  next += 1;
  const id = event.id ?? uid(next);
  await rows(
    database.ownerUrl,
    `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'trace', $11::jsonb)`,
    [id, event.at ?? `${TODAY}T00:00:01Z`, event.actorId ?? OTHER, event.actorRole === undefined ? 'investigator' : event.actorRole, event.action ?? 'graph.expand', event.result ?? 'success', event.source === undefined ? 'demo' : event.source, event.investigation ?? null, event.resourceType ?? null, event.resourceRef ?? null, event.detail === undefined ? null : JSON.stringify(event.detail)],
  );
  return id;
}

const events: AuditEvent[] = [];

function viewOf(options: { readonly restricted?: readonly string[]; readonly audit?: 'refuses'; readonly between?: () => void } = {}) {
  const roles = createRolePolicy();
  const read = createAuditView({
    cursors: createCursorCodec({ key: randomBytes(32), clock: Date.now }),
    store: { listTrailEvents: async (query) => { const found = await listTrailEvents(pool, query); options.between?.(); return found; }, listTrailChoices: (range, limit) => listTrailChoices(pool, range, limit), countTrail: (query) => countTrail(pool, query), listTrailMonths: (query) => listTrailMonths(pool, query), liveInvestigations: (ids) => liveInvestigations(pool, ids) },
    mapping,
    declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve() }),
    policy: {
      ...roles,
      decideSource: async (request) => {
        const answer = await roles.decideSource?.(request);
        if (answer === undefined) throw new Error('expected a decision');
        return answer.allowed && options.restricted?.includes(request.sourceId) === true ? { ...answer, restrictedEntityTypes: ['vault'] } : answer;
      },
    },
    audit: { record: async (event) => { if (options.audit === 'refuses') throw new Error('not stored'); events.push(event); } },
    logger: { warn: () => undefined },
    clock: Date.now,
  });
  return (call: Partial<AuditViewCall> = {}): Promise<AdminAuditResponse> => read({ principal: ADMINISTRATOR, traceId: 'trace', confirm: () => Promise.resolve(), ...call });
}

const idsOf = (page: AdminAuditResponse): string[] => page.items.map((item) => item.id);
const clear = async (): Promise<void> => {
  await rows(database.ownerUrl, 'DELETE FROM audit_events');
};

beforeAll(async () => {
  postgres = await startPostgres();
  database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }, SHIPPED);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  pool = testPool(database.appUrl);
  for (const [id, name] of [[ADMIN, 'Avery Admin'], [OTHER, 'Sam Synthetic']]) await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'local', $2, $3, 'investigator')`, [id, id, name]);
  for (const id of ['demo', 'second', 'ungranted', 'gone']) await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, synthetic, config_hash, identity_hash) VALUES ($1, $1, 'neo4j', 'neo4j://example.test', 'neo4j', 'SECRET', true, 'c', 'i')`, [id]);
  for (const [id, source, caseRef, deleted] of [[LIVE, 'demo', 'CASE-LIVE', false], [DELETED, 'demo', 'CASE-DELETED', true], [ELSEWHERE, 'ungranted', 'CASE-ELSEWHERE', false]] as const) {
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title, case_ref, deleted_at, purge_after) VALUES ($1, $2, 'i', $3, 'A title', $4, $5::timestamptz, $5::timestamptz)`, [id, source, OTHER, caseRef, deleted ? '2026-01-01T00:00:00Z' : null]);
  }
});

afterAll(async () => {
  await pool.end();
  await postgres.stop();
});

describe('which events an Administrator sees', () => {
  it('shows nothing of a source without a grant, configured or not, and both answer alike', async () => {
    await clear();
    const held = await seed({ source: 'demo' });
    await seed({ source: 'ungranted' });
    const ungranted = await viewOf()();
    expect(idsOf(ungranted)).toEqual([held]);
    await seed({ source: 'gone' });
    expect(await viewOf()()).toEqual(ungranted);
    expect(idsOf(await viewOf()({ principal: person([]) }))).toEqual([]);
    // a grant on a source that is no longer configured shows nothing of it
    expect(idsOf(await viewOf()({ principal: person(['gone']) }))).toEqual([]);
    // the same person after the grant was removed
    expect(idsOf(await viewOf()({ principal: person(['second'], 2) }))).toEqual([]);
  });

  it('shows a sourceless event only for an action on the closed list, and a refusal only where its role could not learn from it', async () => {
    await clear();
    const signIn = await seed({ source: null, action: 'auth.signin' });
    const anonymous = await seed({ source: null, action: 'access.denied', result: 'denied', actorId: ANONYMOUS_ACTOR_ID, actorRole: null });
    const byInvestigator = await seed({ source: null, action: 'access.denied', result: 'denied' });
    await seed({ source: null, action: 'access.denied', result: 'denied', actorRole: 'viewer' });
    await seed({ source: null, action: 'access.denied', result: 'denied', actorRole: null });
    await seed({ source: null, action: 'entity.load', result: 'denied' });
    await seed({ source: null, action: 'not.a.known.action' });
    expect(idsOf(await viewOf()({ principal: person([]) })).sort()).toEqual([signIn, anonymous, byInvestigator].sort());
  });

  it('keeps every export event after its investigation is deleted, without the reference, and one of a live investigation with it', async () => {
    await clear();
    const kept: string[] = [];
    for (const action of ['export.create', 'export.download']) for (const result of ['success', 'denied', 'refused']) kept.push(await seed({ action, result, investigation: DELETED }), await seed({ action, result, investigation: LIVE }));
    await seed({ action: 'export.create', result: 'denied', source: 'ungranted', investigation: ELSEWHERE });
    const page = await viewOf()();
    expect(idsOf(page).sort()).toEqual(kept.sort());
    expect(new Set(page.items.map((item) => item.caseRef))).toEqual(new Set(['CASE-LIVE', null]));
  });

  it('never shows an event that names an investigation and no source', async () => {
    await clear();
    await seed({ source: null, action: 'auth.signin', investigation: LIVE });
    await seed({ source: null, action: 'auth.signin', resourceType: 'investigation', resourceRef: LIVE });
    expect(idsOf(await viewOf()())).toEqual([]);
  });

  it('keeps a successful event of a deleted or purged investigation, without its case reference', async () => {
    await clear();
    const deleted = await seed({ action: 'investigation.open', investigation: DELETED });
    const purged = await seed({ action: 'investigation.open', investigation: UNKNOWN, at: `${TODAY}T00:00:00Z` });
    const removal = await seed({ action: 'investigation.delete', at: `${TODAY}T00:00:02Z` });
    const page = await viewOf()();
    expect(idsOf(page)).toEqual([removal, deleted, purged]);
    expect(page.items.map((item) => item.caseRef)).toEqual([null, null, null]);
    expect(JSON.stringify(page)).not.toContain('CASE-');
  });

  it('shows an unchecked investigation id only while it is live on the source of the event, so a deleted, unknown and ungranted id look alike', async () => {
    await clear();
    const live = await seed({ action: 'ai.case-summary', result: 'denied', investigation: LIVE });
    for (const investigation of [DELETED, UNKNOWN, ELSEWHERE]) {
      await seed({ action: 'ai.case-summary', result: 'denied', investigation });
      await seed({ action: 'investigation.open', result: 'failed', investigation });
      // an action that records no investigation is not trusted with one, whatever its result
      await seed({ action: 'graph.expand', investigation });
      await seed({ action: 'evidence.pack.read', result: 'refused', resourceType: 'investigation', resourceRef: investigation });
    }
    const page = await viewOf()();
    expect(page.items).toMatchObject([{ id: live, caseRef: 'CASE-LIVE' }]);
    expect(page.items).toHaveLength(1);
  });

  it('keeps an export of an investigation that is gone, without its reference', async () => {
    await clear();
    const made = await seed({ action: 'export.create', investigation: DELETED });
    expect((await viewOf()()).items).toMatchObject([{ id: made, caseRef: null }]);
  });

  it('shows nothing of an investigation on a source without a grant, even where the event names a granted source', async () => {
    await clear();
    await seed({ action: 'investigation.open', investigation: ELSEWHERE });
    await seed({ action: 'evidence.pack.read', resourceType: 'investigation', resourceRef: ELSEWHERE });
    expect(idsOf(await viewOf()())).toEqual([]);
  });

  it('releases a reference only for the kinds that may be told', async () => {
    await clear();
    const told = [['user', uid(2)], ['investigation', LIVE], ['ask-intent', 'who-owns'], ['entity', 'person:synthetic'], ['made-up', 'x'], ['/v1/search/entities', 'x']] as const;
    for (const [index, [resourceType, resourceRef]] of told.entries()) await seed({ resourceType, resourceRef, at: `${TODAY}T00:00:0${9 - index}Z` });
    expect((await viewOf()()).items.map((item) => item.resource)).toEqual([
      { type: 'user', ref: uid(2), name: 'Sam Synthetic' },
      { type: 'investigation', ref: LIVE },
      { type: 'ask-intent', ref: 'who-owns' },
      { type: 'entity', ref: null },
      null,
      { type: 'request', ref: null },
    ]);
    const restricted = await viewOf({ restricted: ['demo'] })();
    expect(restricted.items[2]?.resource).toEqual({ type: 'ask-intent', ref: null });
    expect(JSON.stringify(restricted)).not.toContain('who-owns');
  });

  it('tells a user account by its name, and one with no account as such', async () => {
    await clear();
    await seed({ action: 'user.role.changed', source: null, resourceType: 'user', resourceRef: OTHER, at: `${TODAY}T00:00:02Z` });
    await seed({ action: 'user.disable', source: null, resourceType: 'user', resourceRef: uid(999), at: `${TODAY}T00:00:01Z` });
    expect((await viewOf()()).items.map((item) => item.resource)).toEqual([
      { type: 'user', ref: OTHER, name: 'Sam Synthetic' },
      { type: 'user', ref: uid(999), name: 'Unknown account' },
    ]);
  });

  it('shows no refused or denied event of a source with types hidden from the person, so a hidden type and an undeclared one look alike', async () => {
    const restricted = viewOf({ restricted: ['demo'] });
    // what the trail holds after a request that named a hidden type, and after one that named a type nobody declares: refused before the read, or answered without the type
    const trails = {
      refusedHidden: [{ action: 'entity.degree_preview', result: 'denied' }],
      refusedUndeclared: [{ action: 'entity.degree_preview', result: 'refused' }],
      answeredHidden: [{ action: 'entity.search', result: 'success' }, { action: 'entity.search', result: 'denied' }],
      answeredUndeclared: [{ action: 'entity.search', result: 'success' }],
    };
    const seen: Record<string, unknown> = {};
    for (const [name, trail] of Object.entries(trails)) {
      await clear();
      for (const [index, event] of trail.entries()) await seed({ ...event, id: uid(500 + index), actorId: ADMIN });
      const page = await restricted();
      seen[name] = [page.items, page.choices, (await restricted({ result: 'denied' })).items];
    }
    expect(seen['refusedHidden']).toEqual(seen['refusedUndeclared']);
    expect(seen['answeredHidden']).toEqual(seen['answeredUndeclared']);
    await clear();
    const denied = await seed({ result: 'denied', source: 'second' });
    await seed({ result: 'refused' });
    expect(idsOf(await restricted())).toEqual([denied]);
  });

  it('keeps, on such a source, the refusals that no type name of the request could have decided', async () => {
    await clear();
    const refused = { lookup: { phase: 'refused', reason: 'lookup-not-allowed' } };
    const kept = [
      await seed({ action: 'access.denied', result: 'denied', actorRole: 'viewer' }),
      await seed({ action: 'investigation.open', result: 'denied' }),
      await seed({ action: 'export.download', result: 'refused', detail: { export: { format: 'json' } } }),
      await seed({ action: 'export.create', result: 'denied', detail: { export: { format: 'json', refusal: 'export-not-allowed' } } }),
      await seed({ action: 'lookup.send', result: 'denied', detail: refused }),
    ];
    // the same actions as other writers record them, and a read
    await seed({ action: 'export.create', result: 'denied' });
    await seed({ action: 'export.create', result: 'refused', detail: { export: { format: 'csv', refusal: 'ends-not-matching' } } });
    await seed({ action: 'lookup.send', result: 'denied' });
    await seed({ action: 'lookup.prepare', result: 'denied', detail: { lookup: { phase: 'refused', reason: 'used-up' } } });
    await seed({ action: 'entity.load', result: 'denied' });
    expect(idsOf(await viewOf({ restricted: ['demo'] })()).sort()).toEqual(kept.sort());
    expect(idsOf(await viewOf()()).length).toBe(10);
  });

  it('keeps the pack events of a deleted or purged investigation, without a reference to it', async () => {
    await clear();
    for (const investigationId of [DELETED, UNKNOWN]) {
      for (const action of ['evidence.pack.create', 'evidence.pack.read', 'evidence.pack.download']) await seed({ action, resourceType: 'investigation', resourceRef: investigationId });
    }
    const page = await viewOf()();
    expect(page.items.map((item) => [item.caseRef, item.resource?.ref])).toEqual(Array.from({ length: 6 }, () => [null, null]));
  });

  it('tells a transfer to every reader with both accounts by name, and each moved investigation only to a reader who may see it', async () => {
    await clear();
    const detail = { ownerTransfer: { from: OTHER, to: ADMIN } };
    const whole = await seed({ action: 'user.investigations.transfer', actorId: ADMIN, actorRole: 'administrator', source: null, resourceType: 'user', resourceRef: OTHER, detail, at: `${TODAY}T00:00:04Z` });
    const live = await seed({ action: 'investigation.transfer', actorId: ADMIN, actorRole: 'administrator', investigation: LIVE, detail, at: `${TODAY}T00:00:03Z` });
    await seed({ action: 'investigation.transfer', actorId: ADMIN, actorRole: 'administrator', investigation: DELETED, detail, at: `${TODAY}T00:00:02Z` });
    await seed({ action: 'investigation.transfer', actorId: ADMIN, actorRole: 'administrator', source: 'ungranted', investigation: ELSEWHERE, detail, at: `${TODAY}T00:00:01Z` });
    const names = [{ field: 'fromAccount', value: 'Sam Synthetic' }, { field: 'toAccount', value: 'Avery Admin' }];

    const page = await viewOf()();

    expect(page.items.map(({ id, resource, details }) => ({ id, resource, details }))).toEqual([
      { id: whole, resource: { type: 'user', ref: OTHER, name: 'Sam Synthetic' }, details: names },
      { id: live, resource: null, details: names },
    ]);
    expect((await viewOf({ restricted: ['demo'] })()).items.map((item) => item.details)).toEqual([names, names]);
    const withoutGrant = await viewOf()({ principal: person(['second']) });
    expect(idsOf(withoutGrant)).toEqual([whole]);
    expect(withoutGrant.items[0]?.details).toEqual(names);
  });

  it('names the people and the system', async () => {
    await clear();
    await seed({ actorId: ADMIN, at: `${TODAY}T00:00:04Z` });
    await seed({ actorId: SYSTEM_ACTOR_ID, actorRole: 'system', at: `${TODAY}T00:00:03Z` });
    await seed({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, at: `${TODAY}T00:00:02Z` });
    await seed({ actorId: uid(77), at: `${TODAY}T00:00:01Z` });
    expect((await viewOf()()).items.map((item) => item.actor.name)).toEqual(['Avery Admin', 'System', 'Not signed in', 'Unknown account']);
  });
});

describe('the pages', () => {
  it('pages equal and close times in one order, with no event twice or left out, and fills each page from visible events only', async () => {
    await clear();
    const expected: string[] = [];
    for (let index = 0; index < 7; index += 1) {
      const at = index < 4 ? `${TODAY}T00:00:05.000002Z` : `${TODAY}T00:00:05.000001Z`;
      expected.push(await seed({ id: uid(500 - index), at }));
      await seed({ source: 'ungranted', at });
    }
    const read = viewOf();
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await read({ limit: '3', cursor });
      seen.push(...idsOf(page));
      cursor = page.nextCursor ?? undefined;
      if (cursor !== undefined) expect(page.items).toHaveLength(3);
    } while (cursor !== undefined);
    expect(seen).toEqual(expected);
  });

  it('refuses a continuation once the range, the limit, the person or their access differs', async () => {
    await clear();
    await seed({});
    await seed({});
    const read = viewOf();
    const cursor = (await read({ limit: '1' })).nextCursor ?? '';
    for (const call of [{ limit: '2' }, { limit: '1', from: '2026-01-01', to: '2026-01-01' }, { limit: '1', principal: person(['demo']) }, { limit: '1', principal: person(['demo', 'second'], 2) }, { limit: '1', principal: { ...ADMINISTRATOR, id: OTHER } }]) {
      await expect(read({ ...call, cursor }), JSON.stringify(call)).rejects.toMatchObject({ code: 'CURSOR_INVALIDATED' });
    }
    expect((await read({ limit: '1', cursor })).items).toHaveLength(1);
  });

  it('releases no page when access changes during the read', async () => {
    await clear();
    await seed({});
    const restricted: string[] = [];
    const read = viewOf({ restricted, between: () => restricted.push('demo') });
    events.length = 0;
    await expect(read()).rejects.toMatchObject({ code: 'CURSOR_INVALIDATED' });
    expect(events).toEqual([]);
  });

  it('releases no page without its own event, and records nothing of what was read', async () => {
    await clear();
    await seed({});
    await expect(viewOf({ audit: 'refuses' })()).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    events.length = 0;
    await viewOf()();
    expect(events).toEqual([{ actorId: ADMIN, actorRole: 'administrator', action: 'audit.list', result: 'success', traceId: 'trace' }]);
  });

  it('reads today unless a range is named, and refuses a range or a limit it cannot serve before anything is read', async () => {
    await clear();
    const today = await seed({});
    const page = await viewOf()();
    expect([page.from, page.to, idsOf(page)]).toEqual([TODAY, TODAY, [today]]);
    const read = viewOf({ between: () => { throw new Error('read'); } });
    for (const call of [{ from: '2026-02-30' }, { from: '2026-03-02', to: '2026-03-01' }, { from: '2026-01-01', to: '2026-02-01' }, { from: '' }, { from: '0000-01-01', to: '0000-01-01' }, { from: '9999-12-31', to: '9999-12-31' }, { limit: '0' }, { limit: '1.5' }, { limit: '-1' }]) {
      await expect(read(call), JSON.stringify(call)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    }
    await expect(read({ limit: '101' })).rejects.toMatchObject({ code: 'QUERY_BUDGET_EXCEEDED', details: { maxPage: 100 } });
    await expect(viewOf()({ from: '2026-01-01', to: '2026-01-31' })).resolves.toMatchObject({ items: [] });
  });
});

describe('the filters', () => {
  it('narrow the visible events, alone and together, and offer only who and what may be seen', async () => {
    await clear();
    const mine = await seed({ actorId: ADMIN, action: 'graph.expand', at: `${TODAY}T00:00:03Z` });
    const theirs = await seed({ actorId: OTHER, action: 'entity.load', result: 'denied', at: `${TODAY}T00:00:02Z` });
    await seed({ actorId: uid(88), action: 'export.create', source: 'ungranted' });
    const read = viewOf();
    expect(idsOf(await read({ actorId: ADMIN }))).toEqual([mine]);
    expect(idsOf(await read({ action: 'entity.load' }))).toEqual([theirs]);
    expect(idsOf(await read({ result: 'denied' }))).toEqual([theirs]);
    expect(idsOf(await read({ actorId: ADMIN, result: 'denied' }))).toEqual([]);
    // a value only an omitted event has answers as one no event has
    expect(await read({ actorId: uid(88) })).toEqual(await read({ actorId: uid(89) }));
    expect(await read({ action: 'export.create' })).toEqual(await read({ action: 'nothing.done' }));
    const { choices } = await read({ actorId: ADMIN });
    expect(choices).toEqual({ actors: { items: [{ id: ADMIN, name: 'Avery Admin' }, { id: OTHER, name: 'Sam Synthetic' }], complete: true }, actions: { items: ['entity.load', 'graph.expand'], complete: true } });
  });

  it('say that a list of choices is incomplete rather than cut it in silence', async () => {
    await clear();
    for (let index = 0; index <= 200; index += 1) await seed({ actorId: uid(5000 + index), action: `graph.expand.${String(index).padStart(3, '0')}` });
    const { choices } = await viewOf()();
    expect([choices.actors.items.length, choices.actors.complete, choices.actions.items.length, choices.actions.complete]).toEqual([200, false, 200, false]);
  });

  it('end the pages of another filter', async () => {
    await clear();
    await seed({});
    await seed({});
    const read = viewOf();
    const cursor = (await read({ limit: '1' })).nextCursor ?? '';
    for (const filter of [{ actorId: OTHER }, { action: 'graph.expand' }, { result: 'success' as const }]) await expect(read({ limit: '1', cursor, ...filter })).rejects.toMatchObject({ code: 'CURSOR_INVALIDATED' });
  });
});

describe('the details of a stored event', () => {
  it('are released whole for a source read whole, and without names and counts where types are hidden', async () => {
    await clear();
    await seed({ action: 'graph.expand', detail: { counts: { nodes: 4, edges: 3, missing: 0 } } });
    await seed({ action: 'entity.load', at: `${TODAY}T00:00:02Z`, detail: { surprise: true } });
    const whole = await viewOf()();
    expect(whole.items.map((item) => [item.details, item.detailsUnavailable])).toEqual([[[], true], [[{ field: 'nodes', value: 4 }, { field: 'edges', value: 3 }, { field: 'missing', value: 0 }], false]]);
    const restricted = await viewOf({ restricted: ['demo'] })();
    expect(restricted.items.map((item) => item.details)).toEqual([[], []]);
  });
});
