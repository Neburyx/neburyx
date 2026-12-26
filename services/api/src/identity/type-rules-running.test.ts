import { draftWriteResponseSchema, errorResponseSchema, exportSchema, investigationResponseSchema, meResponseSchema, saveViewResponseSchema, savedPatternSchema, sourcesResponseSchema, type Investigation, type ProfileExtension } from '@neburyx/contracts';
import { createReadAiNotesRoute } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError, UnrecordedRules, UnreadTypeRules } from '../errors.js';
import { checkSource } from '../source-test/check.js';
import { memoryAppStore } from '../testing/app-store.js';
import { changingRecord } from '../testing/changing-record.js';
import { exportMapping, startExportRig, type ExportRig } from '../testing/export-rig.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { declaredTypesIn } from './source-decision.js';

const mapping = exportMapping({ secondSource: true });
const CANARY = 'CANARY-KEPT-TEXT';
const NAME = 'Ana Silva';
const BOTH = ['demo', 'second'];
const jsonType = { 'content-type': 'application/json' };
const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type'], rows: [ref] };
const definition = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] };
const pattern = { sourceId: 'demo', kind: 'definition', name: 'A pattern', definition };

/** A route of an extension that gives back something stored of the investigation's source and reads nothing of it, beside one the product ships. */
const probe: ProfileExtension = {
  name: 'probe',
  routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe/:id', permission: 'principal', params: z.object({ id: z.string() }), investigation: { param: 'id', missing: 'NOT_FOUND' }, responseSchema: z.unknown(), handler: async () => ({ kept: CANARY }) }, createReadAiNotesRoute({ maxRefs: () => 100, durable: () => ({ record: async () => undefined }) })] }],
};

async function running({ asked = true }: { readonly asked?: boolean } = {}) {
  const record = changingRecord();
  const person = { sources: BOTH };
  const rig = await startExportRig({
    secondSource: true,
    policy: createRolePolicy({ typeRestrictionsOf: () => undefined }),
    declaredTypesOf: declaredTypesIn(mapping, TEST_REFERENCE_KEYS.ruleVersion, asked ? record.read : undefined),
    principal: () => ({ role: 'investigator', grantsVersion: 1, grants: person.sources.map((sourceId) => ({ sourceId, viewSensitive: false })) }),
    extension: probe,
  });
  return { rig, record, person };
}

/** Work of the person on both sources, made while the record holds the rules of the process. */
async function prepared(rig: ExportRig) {
  const investigation = await rig.open();
  const other = await rig.open('second');
  const read = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${investigation.id}` })).json());
  const view = saveViewResponseSchema.parse((await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/views`, headers: { ...jsonType, 'if-match': `"${read.draft.version}"` }, payload: { name: 'A view', notes: null } })).json()).view;
  const current = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: `/v1/investigations/${investigation.id}` })).json());
  const key = rig.newKey();
  const made = exportSchema.parse((await rig.create(investigation.id, table, key)).json());
  const saved = savedPatternSchema.parse((await rig.app.inject({ method: 'POST', url: '/v1/patterns', headers: jsonType, payload: pattern })).json());
  return { investigation: current.investigation, draft: current.draft, basis: current.basis, other, view, key, made, saved };
}
type Work = Awaited<ReturnType<typeof prepared>>;

interface Kind {
  readonly name: string;
  readonly served: number;
  readonly send: (rig: ExportRig, work: Work) => PromiseLike<{ statusCode: number; body: string; json(): unknown }>;
}

const post = (url: string, payload: object, headers: Record<string, string> = {}) => (rig: ExportRig) => rig.app.inject({ method: 'POST', url, headers: { ...jsonType, ...headers }, payload });
const get = (url: string) => (rig: ExportRig) => rig.app.inject({ method: 'GET', url });
const of = (investigation: Investigation) => `/v1/investigations/${investigation.id}`;

const KINDS: readonly Kind[] = [
  { name: 'an entity', served: 200, send: get('/v1/entities/demo/widget/W-1') },
  { name: 'an entity lookup', served: 200, send: post('/v1/entities/lookup', { sourceId: 'demo', ref: { entityType: 'widget', stableId: 'W-1' } }) },
  { name: 'a read of references', served: 200, send: post('/v1/graph/read-refs', { sourceId: 'demo', entities: [ref], edges: [], aggregates: [], derived: [] }) },
  { name: 'a search', served: 200, send: post('/v1/search/entities', { sourceId: 'demo', text: 'W-1' }) },
  { name: 'the source profile', served: 200, send: get('/v1/sources/demo/profile') },
  { name: 'the templates of the source', served: 200, send: get('/v1/templates?sourceId=demo') },
  { name: 'the lookup destinations', served: 200, send: get('/v1/lookup/destinations?sourceId=demo') },
  { name: 'the saved patterns of the source', served: 200, send: get('/v1/patterns?sourceId=demo') },
  { name: 'saving a pattern', served: 201, send: post('/v1/patterns', { ...pattern, name: 'Another pattern' }) },
  { name: 'deleting a saved pattern', served: 200, send: (rig, work) => rig.app.inject({ method: 'DELETE', url: `/v1/patterns/${work.saved.id}`, headers: { 'if-match': `"${work.saved.version}"` } }) },
  { name: 'opening an investigation', served: 201, send: post('/v1/investigations', { sourceId: 'demo', entity: ref, caseRef: 'CASE-2' }) },
  { name: 'a stored investigation, which no source read serves', served: 200, send: (rig, work) => get(of(work.investigation))(rig) },
  { name: 'saving a draft', served: 200, send: (rig, work) => rig.app.inject({ method: 'PUT', url: `${of(work.investigation)}/draft`, headers: { 'if-match': `"${work.draft.version}"` }, payload: { notes: CANARY, layout: work.draft.layout, queryContext: work.draft.queryContext, ...(work.basis === undefined ? {} : { basis: work.basis }) } }) },
  { name: 'renaming an investigation', served: 200, send: (rig, work) => rig.app.inject({ method: 'PUT', url: of(work.investigation), headers: jsonType, payload: { expectedVersion: work.investigation.version, title: CANARY } }) },
  { name: 'closing an investigation', served: 200, send: (rig, work) => post(`${of(work.investigation)}/status`, { status: 'closed', expectedVersion: work.investigation.version })(rig) },
  { name: 'deleting an investigation', served: 200, send: (rig, work) => rig.app.inject({ method: 'DELETE', url: of(work.investigation), headers: { 'if-match': `"${work.investigation.version}"` } }) },
  { name: 'the views of an investigation', served: 200, send: (rig, work) => get(`${of(work.investigation)}/views`)(rig) },
  { name: 'saving a view', served: 201, send: (rig, work) => post(`${of(work.investigation)}/views`, { name: CANARY, notes: null }, { 'if-match': `"${work.draft.version}"` })(rig) },
  { name: 'renaming a view', served: 200, send: (rig, work) => rig.app.inject({ method: 'PUT', url: `${of(work.investigation)}/views/${work.view.id}`, headers: { ...jsonType, 'if-match': `"${work.view.version}"` }, payload: { name: CANARY } }) },
  { name: 'deleting a view', served: 200, send: (rig, work) => post(`${of(work.investigation)}/views/${work.view.id}/delete`, {}, { 'if-match': `"${work.view.version}"` })(rig) },
  { name: 'a new export', served: 201, send: (rig, work) => rig.create(work.investigation.id, table) },
  { name: 'the stored answer of an export, replayed', served: 201, send: (rig, work) => rig.create(work.investigation.id, table, work.key) },
  { name: 'the state of an export', served: 200, send: (rig, work) => rig.get(work.made.id) },
  { name: 'the download of a stored file', served: 200, send: (rig, work) => rig.download(work.made.id) },
];

/** A route of an extension asks for access itself; what the application asks for it before its handler runs is the record alone. */
const EXTENSION: Kind = { name: 'a stored delivery of an extension route', served: 200, send: (rig, work) => get(`/v1/probe/${work.investigation.id}`)(rig) };
const SHIPPED_EXTENSION: Kind = { name: 'the AI notes of a draft, a route of an extension', served: 200, send: (rig, work) => get(`${of(work.investigation)}/draft/ai-notes`)(rig) };
const EVERY = [...KINDS, EXTENSION, SHIPPED_EXTENSION].map((kind) => [kind.name, kind] as const);

const storedIn = async (rig: ExportRig) => JSON.stringify([rig.store.investigations, rig.store.drafts, rig.store.namedViews, rig.store.checks, rig.store.exports.rows, rig.store.exports.keys, rig.store.patternRows, await rig.files.list()]);
const errorOf = (response: { json(): unknown }) => errorResponseSchema.parse(response.json()).error;
const denied = (rig: ExportRig) => rig.events.filter((event) => event.result === 'denied');

describe('a running process while the record holds other rules for a source', () => {
  it.each(EVERY)('answers %s as a source that cannot be reached, changes nothing, and serves the same request once the record is put back', async (_name, kind) => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    const before = await storedIn(rig);
    const calls = rig.executor.calls.length;

    record.differ();
    const refused = await kind.send(rig, work);
    expect(refused.statusCode, refused.body).toBe(503);
    expect(errorOf(refused)).toMatchObject({ code: 'SOURCE_UNAVAILABLE', details: { reason: 'unreachable' } });
    expect(refused.body).not.toContain(CANARY);
    expect(refused.body).not.toContain(NAME);
    expect(await storedIn(rig)).toBe(before);
    expect(rig.executor.calls).toHaveLength(calls);
    expect(denied(rig)).toEqual([]);

    record.restore();
    const served = await kind.send(rig, work);
    expect(served.statusCode, served.body).toBe(kind.served);
    await rig.stop();
  });

  it.each(EVERY)('refuses %s as for a database failure where the record cannot be read, and changes nothing', async (_name, kind) => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    const before = await storedIn(rig);
    const calls = rig.executor.calls.length;

    record.fail();
    const refused = await kind.send(rig, work);
    expect(refused.statusCode, refused.body).toBe(500);
    expect(errorOf(refused).code).toBe('INTERNAL_ERROR');
    expect(refused.body).not.toContain(CANARY);
    expect(await storedIn(rig)).toBe(before);
    expect(rig.executor.calls).toHaveLength(calls);
    expect(denied(rig)).toEqual([]);
    await rig.stop();
  });

  /** What a person with no grant on the source is answered and leaves behind, under the rules of the process or under others. */
  const withoutTheGrant = async (kind: Kind, differing: boolean) => {
    const { rig, record, person } = await running();
    const work = await prepared(rig);
    person.sources = ['second'];
    if (differing) record.differ();
    const asked = record.reads();
    const response = await kind.send(rig, work);
    const answered = response.statusCode < 300 ? 'served' : errorOf(response).code;
    // a refusal stores its own answer under the key, so the keys are not compared
    const kept = [rig.store.investigations, rig.store.namedViews, rig.store.exports.rows, rig.store.patternRows].map((rows) => rows.length);
    const outcome = { status: response.statusCode, answered, kept, files: (await rig.files.list()).length, asked: record.reads() - asked };
    await rig.stop();
    return outcome;
  };

  it.each(KINDS.map((kind) => [kind.name, kind] as const))('answers %s to a person without the grant as before, and does not ask the record for them', async (_name, kind) => {
    const matching = await withoutTheGrant(kind, false);
    const differing = await withoutTheGrant(kind, true);
    expect(differing).toEqual(matching);
    expect(differing.answered).not.toBe('SOURCE_UNAVAILABLE');
    expect(differing.asked).toBe(0);
  });

  it('asks every time where the database has no table of the record yet, so that rules recorded later refuse the next request', async () => {
    const { rig, record } = await running();
    record.noTable();
    const investigation = await rig.open();
    const asked = record.reads();
    expect((await get(of(investigation))(rig)).statusCode).toBe(200);
    expect(record.reads()).toBeGreaterThan(asked);
    record.differ();
    expect(errorOf(await get(of(investigation))(rig)).code).toBe('SOURCE_UNAVAILABLE');
    await rig.stop();
  });

  it('keeps nothing under the idempotency key of a refused export, so that the same request with the same key succeeds once the record is put back', async () => {
    const { rig, record } = await running();
    const investigation = await rig.open();
    const key = rig.newKey();
    record.differ();
    expect(errorOf(await rig.create(investigation.id, table, key)).code).toBe('SOURCE_UNAVAILABLE');
    expect([rig.store.exports.keys, rig.store.exports.rows]).toEqual([[], []]);
    record.restore();
    const made = await rig.create(investigation.id, table, key);
    expect(made.statusCode, made.body).toBe(201);
    await rig.stop();
  });

  it('serves another source, whose recorded rules are those of the process', async () => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    record.differ();
    expect((await get(of(work.other))(rig)).statusCode).toBe(200);
    expect((await get('/v1/entities/second/widget/W-1')(rig)).statusCode).toBe(200);
    await rig.stop();
  });

  it('would serve a stored investigation under other rules where the record were not asked', async () => {
    const { rig, record } = await running({ asked: false });
    const work = await prepared(rig);
    record.differ();
    expect((await get(of(work.investigation))(rig)).statusCode).toBe(200);
    await rig.stop();
  });
});

describe('what names several sources while the record holds other rules for one', () => {
  const listSchema = z.object({ items: z.array(z.object({ id: z.string(), title: z.string(), sourceId: z.string(), startingEntity: z.unknown(), nodeCount: z.number().nullable() })) });

  it('keeps the rows of that source in the list of investigations, with no generated title, starting entity or count, and leaves the others as they were', async () => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    const listed = async () => listSchema.parse((await get('/v1/investigations')(rig)).json()).items;
    const before = await listed();
    record.differ();
    const after = await listed();

    expect(after.map((item) => item.id).sort()).toEqual([work.investigation.id, work.other.id].sort());
    const held = after.find((item) => item.sourceId === 'demo');
    expect(held).toMatchObject({ startingEntity: null, nodeCount: null });
    expect(held?.title).not.toBe(work.investigation.title);
    expect(after.find((item) => item.sourceId === 'second')).toEqual(before.find((item) => item.sourceId === 'second'));
    await rig.stop();
  });

  it('keeps the source on /v1/me without asking the record, and leaves it out of the list of sources', async () => {
    const { rig, record } = await running();
    const me = async () => meResponseSchema.parse((await get('/v1/me')(rig)).json()).sources.map((source) => source.sourceId).sort();
    const sources = async () => sourcesResponseSchema.parse((await get('/v1/sources')(rig)).json()).items.map((source) => source.id);
    expect([await me(), await sources()]).toEqual([BOTH, BOTH]);

    record.differ();
    expect([await me(), await sources()]).toEqual([BOTH, ['second']]);
    record.fail();
    expect(await me()).toEqual(BOTH);
    expect(errorOf(await get('/v1/sources')(rig)).code).toBe('INTERNAL_ERROR');
    await rig.stop();
  });
});

describe('a check of a source that the rules stop', () => {
  const [demo] = mapping.sources;
  if (demo === undefined) throw new Error('the fixture has a source');
  const checked = async (failure: AppError) => {
    const store = memoryAppStore();
    await store.syncSources(mapping.sources);
    const outcome = await checkSource({ store, clock: () => 0 }, demo, () => Promise.reject(failure), 'trace', null).then(
      () => undefined,
      (error: unknown) => error,
    );
    return { outcome, stored: store.checks.length };
  };

  it.each([
    ['other rules are recorded', new UnrecordedRules()],
    ['the record cannot be read', new UnreadTypeRules()],
  ])('stores no verdict about the source where %s', async (_name, failure) => {
    expect(await checked(failure)).toEqual({ outcome: failure, stored: 0 });
  });

  it('stores one for a source that cannot be reached', async () => {
    expect(await checked(new AppError('SOURCE_UNAVAILABLE', undefined, 'unreachable'))).toEqual({ outcome: undefined, stored: 1 });
  });
});
