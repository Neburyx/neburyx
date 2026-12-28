import { draftWriteResponseSchema, errorResponseSchema, exportSchema, investigationListResponseSchema, investigationResponseSchema, meResponseSchema, ownedViewListResponseSchema, saveViewResponseSchema, savedPatternSchema, sourcesResponseSchema, type Investigation, type MeResponse, type ProfileExtension } from '@neburyx/contracts';
import { createReadAiNotesRoute } from '@neburyx/ee-ask';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AppError, UnrecordedRules, UnreadTypeRules } from '../errors.js';
import { createLogger } from '../logger.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { checkSource } from '../source-test/check.js';
import { reportFromServer } from '../source-test/report.js';
import { memoryAppStore } from '../testing/app-store.js';
import { documentsRulesRefusal } from '../testing/openapi-refusals.js';
import { changingRecord } from '../testing/changing-record.js';
import { exportMapping, startExportRig, type ExportRig } from '../testing/export-rig.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { createUnrecordedNote } from '../type-rules/against-record.js';
import { declaredTypesIn } from './source-decision.js';

const mapping = exportMapping({ secondSource: true });
const CANARY = 'CANARY-KEPT-TEXT';
const NAME = 'Ana Silva';
const BOTH = ['demo', 'second'];
const jsonType = { 'content-type': 'application/json' };
const RULES_DIFFER = "This server's type rules differ from the recorded ones; compare them with neburyx type-rules, then restart it with the recorded file.";
const UNREACHABLE = 'The source could not be reached.';
const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type'], rows: [ref] };
const definition = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] };
const pattern = { sourceId: 'demo', kind: 'definition', name: 'A pattern', definition };

/** A route of an extension that gives back something stored of the investigation's source and reads nothing of it, beside one the product ships and one that names investigations as a list of chats does. */
const probeOf = (chats: { ids: readonly string[] }): ProfileExtension => ({
  name: 'probe',
  routeGroups: [{ routes: [
    { method: 'GET', url: '/v1/probe/:id', permission: 'principal', params: z.object({ id: z.string() }), investigation: { param: 'id', missing: 'NOT_FOUND' }, responseSchema: z.unknown(), handler: async () => ({ kept: CANARY }) },
    { method: 'GET', url: '/v1/probe-chats', permission: 'principal', responseSchema: z.unknown(), handler: async (request) => request.chatInvestigations?.(chats.ids) },
    createReadAiNotesRoute({ maxRefs: () => 100, durable: () => ({ record: async () => undefined }) }),
  ] }],
});

async function running({ asked = true }: { readonly asked?: boolean } = {}) {
  const record = changingRecord();
  const person: { id?: string; sources: readonly string[]; role: 'administrator' | 'investigator' | 'viewer' } = { sources: BOTH, role: 'investigator' };
  const chats: { ids: readonly string[] } = { ids: [] };
  const rig = await startExportRig({
    secondSource: true,
    policy: createRolePolicy({ typeRestrictionsOf: () => undefined }),
    declaredTypesOf: declaredTypesIn(mapping, TEST_REFERENCE_KEYS.ruleVersion, asked ? record.read : undefined),
    principal: () => ({ role: person.role, ...(person.id === undefined ? {} : { id: person.id }), grantsVersion: 1, grants: person.sources.map((sourceId) => ({ sourceId, viewSensitive: false })) }),
    extension: probeOf(chats),
  });
  return { rig, record, person, chats };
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
  /** As the API description writes it; absent for the route of the probe, which it does not hold. */
  readonly route?: string;
  readonly served: number;
  readonly send: (rig: ExportRig, work: Work) => PromiseLike<{ statusCode: number; body: string; json(): unknown }>;
}

const post = (url: string, payload: object, headers: Record<string, string> = {}) => (rig: ExportRig) => rig.app.inject({ method: 'POST', url, headers: { ...jsonType, ...headers }, payload });
const get = (url: string) => (rig: ExportRig) => rig.app.inject({ method: 'GET', url });
const of = (investigation: Investigation) => `/v1/investigations/${investigation.id}`;

const KINDS: readonly Kind[] = [
  { name: 'an entity', route: 'GET /v1/entities/{sourceId}/{entityType}/{stableId}', served: 200, send: get('/v1/entities/demo/widget/W-1') },
  { name: 'an entity lookup', route: 'POST /v1/entities/lookup', served: 200, send: post('/v1/entities/lookup', { sourceId: 'demo', ref: { entityType: 'widget', stableId: 'W-1' } }) },
  { name: 'a read of references', route: 'POST /v1/graph/read-refs', served: 200, send: post('/v1/graph/read-refs', { sourceId: 'demo', entities: [ref], edges: [], aggregates: [], derived: [] }) },
  { name: 'a search', route: 'POST /v1/search/entities', served: 200, send: post('/v1/search/entities', { sourceId: 'demo', text: 'W-1' }) },
  { name: 'the source profile', route: 'GET /v1/sources/{id}/profile', served: 200, send: get('/v1/sources/demo/profile') },
  { name: 'the templates of the source', route: 'GET /v1/templates', served: 200, send: get('/v1/templates?sourceId=demo') },
  { name: 'the lookup destinations', route: 'GET /v1/lookup/destinations', served: 200, send: get('/v1/lookup/destinations?sourceId=demo') },
  { name: 'the saved patterns of the source', route: 'GET /v1/patterns', served: 200, send: get('/v1/patterns?sourceId=demo') },
  { name: 'saving a pattern', route: 'POST /v1/patterns', served: 201, send: post('/v1/patterns', { ...pattern, name: 'Another pattern' }) },
  { name: 'deleting a saved pattern', route: 'DELETE /v1/patterns/{id}', served: 200, send: (rig, work) => rig.app.inject({ method: 'DELETE', url: `/v1/patterns/${work.saved.id}`, headers: { 'if-match': `"${work.saved.version}"` } }) },
  { name: 'opening an investigation', route: 'POST /v1/investigations', served: 201, send: post('/v1/investigations', { sourceId: 'demo', entity: ref, caseRef: 'CASE-2' }) },
  { name: 'a stored investigation, which no source read serves', route: 'GET /v1/investigations/{id}', served: 200, send: (rig, work) => get(of(work.investigation))(rig) },
  { name: 'saving a draft', route: 'PUT /v1/investigations/{id}/draft', served: 200, send: (rig, work) => rig.app.inject({ method: 'PUT', url: `${of(work.investigation)}/draft`, headers: { 'if-match': `"${work.draft.version}"` }, payload: { notes: CANARY, layout: work.draft.layout, queryContext: work.draft.queryContext, ...(work.basis === undefined ? {} : { basis: work.basis }) } }) },
  { name: 'renaming an investigation', route: 'PUT /v1/investigations/{id}', served: 200, send: (rig, work) => rig.app.inject({ method: 'PUT', url: of(work.investigation), headers: jsonType, payload: { expectedVersion: work.investigation.version, title: CANARY } }) },
  { name: 'closing an investigation', route: 'POST /v1/investigations/{id}/status', served: 200, send: (rig, work) => post(`${of(work.investigation)}/status`, { status: 'closed', expectedVersion: work.investigation.version })(rig) },
  { name: 'deleting an investigation', route: 'DELETE /v1/investigations/{id}', served: 200, send: (rig, work) => rig.app.inject({ method: 'DELETE', url: of(work.investigation), headers: { 'if-match': `"${work.investigation.version}"` } }) },
  { name: 'the views of an investigation', route: 'GET /v1/investigations/{id}/views', served: 200, send: (rig, work) => get(`${of(work.investigation)}/views`)(rig) },
  { name: 'saving a view', route: 'POST /v1/investigations/{id}/views', served: 201, send: (rig, work) => post(`${of(work.investigation)}/views`, { name: CANARY, notes: null }, { 'if-match': `"${work.draft.version}"` })(rig) },
  { name: 'renaming a view', route: 'PUT /v1/investigations/{id}/views/{viewId}', served: 200, send: (rig, work) => rig.app.inject({ method: 'PUT', url: `${of(work.investigation)}/views/${work.view.id}`, headers: { ...jsonType, 'if-match': `"${work.view.version}"` }, payload: { name: CANARY } }) },
  { name: 'deleting a view', route: 'POST /v1/investigations/{id}/views/{viewId}/delete', served: 200, send: (rig, work) => post(`${of(work.investigation)}/views/${work.view.id}/delete`, {}, { 'if-match': `"${work.view.version}"` })(rig) },
  { name: 'a new export', route: 'POST /v1/investigations/{id}/exports', served: 201, send: (rig, work) => rig.create(work.investigation.id, table) },
  { name: 'the stored answer of an export, replayed', route: 'POST /v1/investigations/{id}/exports', served: 201, send: (rig, work) => rig.create(work.investigation.id, table, work.key) },
  { name: 'the state of an export', route: 'GET /v1/exports/{id}', served: 200, send: (rig, work) => rig.get(work.made.id) },
  { name: 'the download of a stored file', route: 'GET /v1/exports/{id}/download', served: 200, send: (rig, work) => rig.download(work.made.id) },
];

/** A route of an extension asks for access itself; what the application asks for it before its handler runs is the record alone. */
const EXTENSION: Kind = { name: 'a stored delivery of an extension route', served: 200, send: (rig, work) => get(`/v1/probe/${work.investigation.id}`)(rig) };
const SHIPPED_EXTENSION: Kind = { name: 'the AI notes of a draft, a route of an extension', route: 'GET /v1/investigations/{id}/draft/ai-notes', served: 200, send: (rig, work) => get(`${of(work.investigation)}/draft/ai-notes`)(rig) };
const EVERY = [...KINDS, EXTENSION, SHIPPED_EXTENSION].map((kind) => [kind.name, kind] as const);

const storedIn = async (rig: ExportRig) => JSON.stringify([rig.store.investigations, rig.store.drafts, rig.store.namedViews, rig.store.checks, rig.store.exports.rows, rig.store.exports.keys, rig.store.patternRows, await rig.files.list()]);
const errorOf = (response: { json(): unknown }) => errorResponseSchema.parse(response.json()).error;
const denied = (rig: ExportRig) => rig.events.filter((event) => event.result === 'denied');

describe('a running process while the record holds other rules for a source', () => {
  it.each([...KINDS, SHIPPED_EXTENSION].map((kind) => [kind.name, kind.route ?? ''] as const))('has the refusal of %s in the API description', (_name, route) => {
    expect(documentsRulesRefusal(route)).toEqual([true, true]);
  });

  it('refuses the restores, the copy, the oversight and the lists over stored work as the API description says', async () => {
    for (const how of ['differ', 'damage', 'fail'] as const) {
      const { rig, record, person } = await running();
      const work = await prepared(rig);
      const removed = await rig.open();
      const read = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: of(removed) })).json());
      const gone = (await rig.app.inject({ method: 'DELETE', url: of(removed), headers: { 'if-match': `"${read.draft.version}"` } })).json<{ version: number }>();
      expect((await post(`${of(work.investigation)}/views/${work.view.id}/delete`, {}, { 'if-match': `"${work.view.version}"` })(rig)).statusCode).toBe(200);
      const current = investigationResponseSchema.parse((await rig.app.inject({ method: 'GET', url: of(work.investigation) })).json());
      record[how]();
      const [status, documented] = how === 'differ' ? ([503, 0] as const) : ([500, 1] as const);
      const answers = async (route: string, expected: number, reply: PromiseLike<{ statusCode: number }>) => {
        expect((await reply).statusCode, `${route} (${how})`).toBe(expected);
        if (expected === status) expect(documentsRulesRefusal(route)[documented], `${route} (${how})`).toBe(true);
      };

      await answers('POST /v1/investigations/{id}/restore', status, post(`${of(removed)}/restore`, { expectedVersion: gone.version })(rig));
      await answers('POST /v1/investigations/{id}/views/{viewId}/restore', status, rig.app.inject({ method: 'POST', url: `${of(work.investigation)}/views/${work.view.id}/restore`, headers: { 'if-match': `"${current.draft.version}"` } }));
      await answers('POST /v1/patterns/{id}/copy', status, post(`/v1/patterns/${work.saved.id}/copy`, {})(rig));
      // a list keeps the rows of a source whose rules differ or cannot be read by itself, so only a record that cannot be read at all refuses it
      const listed = how === 'fail' ? 500 : 200;
      for (const list of ['/v1/sources', '/v1/investigations', '/v1/views']) await answers(`GET ${list}`, listed, get(list)(rig));
      Object.assign(person, { role: 'administrator', id: '01a2b9c7-0000-7000-8000-000000000999' });
      await answers('GET /v1/investigations/{id}/oversight', status, get(`${of(work.investigation)}/oversight`)(rig));
      await rig.stop();
    }
  });

  it('gives the profile no 304 for its own tag while the record differs or cannot be read, and gives it again once the record is put back', async () => {
    const { rig, record } = await running();
    const profile = (tag?: string) => rig.app.inject({ url: '/v1/sources/demo/profile', headers: tag === undefined ? {} : { 'if-none-match': tag } });
    const tag = String((await profile()).headers['etag']);
    expect((await profile(tag)).statusCode).toBe(304);

    record.differ();
    const differs = await profile(tag);
    expect([differs.statusCode, errorOf(differs).retryable, differs.headers['etag']]).toEqual([503, true, undefined]);
    record.fail();
    const unread = await profile(tag);
    expect([unread.statusCode, unread.headers['etag']]).toEqual([500, undefined]);
    record.restore();
    expect((await profile(tag)).statusCode).toBe(304);
    await rig.stop();
  });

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

  const ONE_SOURCE = [
    ['other rules are recorded for it', 'differ'],
    ['its row cannot be read', 'damage'],
  ] as const;

  it.each(ONE_SOURCE)('keeps the rows of a source in the list of investigations where %s, with no generated title, starting entity or count, and leaves the others as they were', async (_why, change) => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    const listed = async () => listSchema.parse((await get('/v1/investigations')(rig)).json()).items;
    const before = await listed();
    record[change]();
    const after = await listed();

    expect(after.map((item) => item.id).sort()).toEqual([work.investigation.id, work.other.id].sort());
    const held = after.find((item) => item.sourceId === 'demo');
    expect(held).toMatchObject({ startingEntity: null, nodeCount: null });
    expect(held?.title).not.toBe(work.investigation.title);
    expect(after.find((item) => item.sourceId === 'second')).toEqual(before.find((item) => item.sourceId === 'second'));
    await rig.stop();
  });

  it.each(ONE_SOURCE)('keeps the source in the list of sources where %s, and fails that list where the record cannot be read', async (_why, change) => {
    const { rig, record } = await running();
    const sources = async () => sourcesResponseSchema.parse((await get('/v1/sources')(rig)).json()).items.map((source) => source.id);
    expect(await sources()).toEqual(BOTH);

    record[change]();
    expect(await sources()).toEqual(BOTH);
    record.fail();
    expect(errorOf(await get('/v1/sources')(rig)).code).toBe('INTERNAL_ERROR');
    await rig.stop();
  });

  /** The entry of each source on /v1/me, by its id, and the headers of the answer. */
  const meOf = async (rig: ExportRig) => {
    const response = await rig.app.inject({ url: '/v1/me', headers: { 'if-none-match': '*' } });
    expect(response.statusCode, response.body).toBe(200);
    return { sources: Object.fromEntries(meResponseSchema.parse(response.json()).sources.map((source) => [source.sourceId, source])), headers: response.headers };
  };

  /** What the page holds of a source is confirmed by these texts. */
  const textsOf = (source: MeResponse['sources'][number] | undefined) => [typeof source?.access, typeof source?.allowanceTag, typeof source?.sourceTag, source?.reusable];
  const CONFIRMED = ['string', 'string', 'string', true];
  const UNCONFIRMED = ['undefined', 'undefined', 'undefined', false];

  it.each(ONE_SOURCE)('keeps the source on /v1/me with no text of it and not to be kept where %s, and gives the other source its texts as before', async (_why, change) => {
    const { rig, record } = await running();
    const before = await meOf(rig);
    expect(BOTH.map((id) => textsOf(before.sources[id]))).toEqual([CONFIRMED, CONFIRMED]);

    record[change]();
    const { access: _access, allowanceTag: _allowance, sourceTag: _source, ...held } = before.sources['demo'] ?? {};
    expect((await meOf(rig)).sources).toEqual({ demo: { ...held, reusable: false }, second: before.sources['second'] });
    record.restore();
    expect((await meOf(rig)).sources).toEqual(before.sources);
    await rig.stop();
  });

  it('answers /v1/me with no text of any source and none to be kept while the record cannot be read at all', async () => {
    const { rig, record } = await running();
    record.fail();
    const { sources } = await meOf(rig);
    expect(BOTH.map((id) => textsOf(sources[id]))).toEqual([UNCONFIRMED, UNCONFIRMED]);
    await rig.stop();
  });

  it('reads the record once for the sources /v1/me lists, and lets no answer of it be stored or revalidated', async () => {
    const { rig, record } = await running();
    const asked = record.reads();
    const { headers } = await meOf(rig);
    expect(record.reads() - asked).toBe(1);
    expect([headers['cache-control'], headers['etag']]).toEqual(['no-store', undefined]);
    await rig.stop();
  });

  it.each(ONE_SOURCE)('keeps the rows of named views where %s, under the name the person gave and no generated title of that source', async (_why, change) => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    const listed = async () => ownedViewListResponseSchema.parse((await get('/v1/views')(rig)).json());
    const before = await listed();
    record[change]();
    const after = await listed();

    expect(before.items.map((view) => view.investigation.title)).toEqual([work.investigation.title]);
    expect(after.items.map((view) => [view.name, view.investigation.title])).toEqual([['A view', 'Investigation']]);
    expect(after.count).toEqual(before.count);
    await rig.stop();
  });

  it.each(ONE_SOURCE)('names no generated title of a source to a list of chats where %s, and leaves the other source as it was', async (_why, change) => {
    const { rig, record, chats } = await running();
    const work = await prepared(rig);
    const listed = async () => {
      chats.ids = [work.investigation.id, work.other.id];
      return z.array(z.object({ id: z.string(), title: z.string(), caseRef: z.string().nullable() })).parse((await get('/v1/probe-chats')(rig)).json());
    };
    const before = await listed();
    record[change]();
    const after = await listed();

    expect(after.map((chat) => chat.id).sort()).toEqual([work.investigation.id, work.other.id].sort());
    expect(after.find((chat) => chat.id === work.investigation.id)?.title).toBe('Investigation');
    expect(after.find((chat) => chat.id === work.other.id)).toEqual(before.find((chat) => chat.id === work.other.id));
    await rig.stop();
  });

  it.each(ONE_SOURCE)('matches the text filter against what each row shows where %s, and counts and pages the rows that match', async (_why, change) => {
    const { rig, record } = await running();
    const work = await prepared(rig);
    const found = async (query: string) => investigationListResponseSchema.parse((await get(`/v1/investigations?${query}`)(rig)).json());
    const shownOf = encodeURIComponent(work.investigation.title);
    expect((await found(`q=${shownOf}`)).items.map((item) => item.sourceId).sort()).toEqual(BOTH);
    record[change]();

    const hidden = await found(`q=${shownOf}`);
    expect([hidden.items.map((item) => item.sourceId), hidden.matching.value]).toEqual([['second'], 1]);
    const replaced = await found('q=Investigation&limit=1');
    expect([replaced.items.map((item) => item.id), replaced.matching.value, replaced.nextCursor]).toEqual([[work.investigation.id], 1, null]);
    const first = await found('limit=1');
    const second = await found(`limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`);
    expect([...first.items, ...second.items].map((item) => item.id).sort()).toEqual([work.investigation.id, work.other.id].sort());
    expect([first.matching.value, second.nextCursor]).toEqual([2, null]);
    await rig.stop();
  });
});

describe('the list of sources while the record holds other rules for one', () => {
  const [demo] = mapping.sources;
  if (demo === undefined) throw new Error('the fixture has a source');
  const server = { name: 'Neo4j Kernel', version: '5.26.32', edition: 'community' as const, product: 'Neo4j', versionSupported: true, operations: [] };
  const CHECK = reportFromServer(demo, server, false, '2026-11-02T10:00:00.000Z', {
    mapping: { status: 'warn', findings: [{ severity: 'warn', check: 'sort-index', entityType: 'widget', message: 'entity type "widget": no sort index' }] },
    degrees: { status: 'warn', foundOn: 'Neo4j 5.26.32', types: [{ entityType: 'widget', result: 'not-cheap', basis: 'expand', relationshipTypes: ['MADE_FROM'] }], warnings: ['Degree counts are estimated for widget: no cheap per-type degree index'] },
  });

  async function listedTo(role: 'administrator' | 'investigator' | 'viewer') {
    const { rig, record, person } = await running();
    person.role = role;
    await rig.store.recordSourceCheck({ id: '0192f000-0000-7000-8000-00000000c001', report: CHECK, triggeredBy: null, identityHash: identityHashOf(demo), configHash: demo.configHash });
    const items = async () => sourcesResponseSchema.parse((await get('/v1/sources')(rig)).json()).items;
    return { rig, record, items };
  }

  it.each([
    ['an Administrator', 'administrator', RULES_DIFFER],
    ['an Investigator', 'investigator', UNREACHABLE],
    ['a Viewer', 'viewer', UNREACHABLE],
  ] as const)('shows %s the source unavailable with their sentence and nothing of its mapping or checks, and writes nothing', async (_who, role, sentence) => {
    const { rig, record, items } = await listedTo(role);
    const before = await items();
    const rows = structuredClone(await rig.store.listSources());
    const checks = structuredClone(rig.store.checks);
    expect(before[0]).toMatchObject({ id: 'demo', mappingSummary: { entityTypes: 2 }, lastTest: { degreeStatus: 'warn' } });
    record.differ();
    const after = await items();

    expect(after[0]).toEqual({ id: 'demo', alias: before[0]?.alias, state: 'unavailable', stateReason: sentence, readOnly: true, synthetic: before[0]?.synthetic, lastTestAt: before[0]?.lastTestAt, lastTest: null, mappingSummary: null, demoCase: null });
    expect(JSON.stringify(after[0])).not.toMatch(/widget|MADE_FROM|Neo4j/i);
    expect(after[1]).toEqual(before[1]);
    expect([await rig.store.listSources(), rig.store.checks]).toEqual([rows, checks]);

    record.restore();
    expect(await items()).toEqual(before);
    await rig.stop();
  });

  it('reads no stored check of that source', async () => {
    const { rig, record, items } = await listedTo('administrator');
    const asked = vi.spyOn(rig.store, 'latestChecksFor');
    record.differ();
    await items();
    expect(asked.mock.calls.map(([sources]) => sources.map((source) => source.id))).toEqual([['second']]);
    await rig.stop();
  });
});

describe('the log of a source whose recorded rules differ', () => {
  it('says so once for each source, naming the command and no person or value', async () => {
    const lines: string[] = [];
    const logger = createLogger({ write: (line: string) => void lines.push(line) });
    const record = changingRecord();
    const declared = declaredTypesIn(mapping, TEST_REFERENCE_KEYS.ruleVersion, record.read, createUnrecordedNote(logger));
    const rig = await startExportRig({ secondSource: true, policy: createRolePolicy({ typeRestrictionsOf: () => undefined }), declaredTypesOf: declared, principal: () => ({ role: 'investigator', grantsVersion: 1, grants: BOTH.map((sourceId) => ({ sourceId, viewSensitive: false })) }) });
    record.differ();
    for (const url of ['/v1/entities/demo/widget/W-1', '/v1/sources/demo/profile', '/v1/sources', '/v1/investigations']) await get(url)(rig);

    expect(lines.map((line) => JSON.parse(line) as object)).toEqual([expect.objectContaining({ event: 'source.type_rules_differ', sourceId: 'demo', msg: expect.stringContaining('neburyx type-rules') })]);
    expect(lines.join('')).not.toMatch(/W-1|Ana Silva|0192f000|widget|investigator/);
    await rig.stop();
  });

  it('writes one line for each of two sources that differ', () => {
    const lines: object[] = [];
    const note = createUnrecordedNote({ warn: (fields: object) => void lines.push(fields) });
    for (const sourceId of ['demo', 'second', 'demo', 'second']) note(sourceId);
    expect(lines).toEqual([{ event: 'source.type_rules_differ', sourceId: 'demo' }, { event: 'source.type_rules_differ', sourceId: 'second' }]);
  });
});

describe('a check of a source that the rules stop', () => {
  const [demo] = mapping.sources;
  if (demo === undefined) throw new Error('the fixture has a source');
  const checked = async (failure: AppError) => {
    const store = memoryAppStore();
    await store.syncSources(mapping.sources);
    const outcome = await checkSource({ store, mapping, clock: () => 0 }, demo, () => Promise.reject(failure), 'trace', null).then(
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
