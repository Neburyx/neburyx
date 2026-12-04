import { askResumeInputSchema, searchMoreResultSchema, type AskResumeInput, type AskResumeRun, type AskRunner, type ExpandResponse, type SearchResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { entityRows } from '../testing/entity-fixtures.js';
import { createEntityReader } from '../entities/entity-reader.js';
import { assembleGate } from '../gate/assemble.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { EXPAND_NEIGHBORS_ID } from '../gate/templates/expand-neighbors.js';
import { createExpandService } from '../graph/expand-service.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Principal, Seams } from '../seams/seams.js';
import { createSearchService } from '../search/search-service.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, searchModelOf, storedHits, withSchema, type StoredNode } from '../testing/search-fixtures.js';
import { createAskRunnerFactory } from './ask-runner.js';

const TEXT = 'needle';
const MATCHES = 61;
const LEAVES = 5;
const NOW = 1_000_000;
const THIRTY_MINUTES = 30 * 60 * 1000;

const entities = [
  { type: 'hub', label: 'Hub', stable_id: 'hubId' },
  { type: 'leaf', label: 'Leaf', stable_id: 'leafId' },
  { type: 'other', label: 'Other', stable_id: 'otherId' },
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', search: ['widgetId', 'nickname'], reference: ['batchRef'] },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId', search: ['gadgetId'] },
];
const relationships = [
  { type: 'LINKED', from: 'hub', to: 'leaf', stable_id: 'relId', observed_at: 'seenAt' },
  { type: 'SEEN', from: 'hub', to: 'leaf' },
  { type: 'MET', from: 'hub', to: 'other' },
  { type: 'MADE_FROM', from: 'widget', to: 'gadget', stable_id: 'linkId', evidence: ['recordId'] },
];
const sourceOf = (id: string) => baseSource({ id, entities, relationships });
const mapping = parseMapping(fileOf(sourceOf('demo'), sourceOf('demo2')), 'neburyx.yaml');

const hub = plainNode(['Hub'], { hubId: 'H-1' }, 'e-hub');
const leaf = (index: number) => plainNode(['Leaf'], { leafId: `l${index}` }, `e-l${index}`);
const leafRows = Array.from({ length: LEAVES }, (_, index) => ({ a: hub, m: leaf(index), rel: plainRelationship('LINKED', hub, leaf(index), { relId: `r${index}` }, `rel-${index}`), phase: 2, ts: null, id: `r${index}`, rtype: 'LINKED', dir: 'out', ntype: 'leaf', flag: null, members: null, first: null }));
const SEEN_ID = (index: number): string => `s${index}`;
const seenRows = Array.from({ length: LEAVES }, (_, index) => ({ a: hub, m: leaf(index), rel: plainRelationship('SEEN', hub, leaf(index), {}, `seen-${index}`), phase: 2, ts: null, id: SEEN_ID(index), rtype: 'SEEN', dir: 'out', ntype: 'leaf', flag: null, members: null, first: null }));

const GADGET: StoredNode = { elementId: '4:g:0', label: 'Gadget', properties: { gadgetId: 'GD-0' } };
const widgets: StoredNode[] = Array.from({ length: MATCHES }, (_, index) => ({ elementId: `4:w:${index}`, label: 'Widget', properties: { widgetId: `W-${index}`, nickname: TEXT, batchRef: TEXT } }));
const links = widgets.map((widget, index) => ({ elementId: `5:r:${index}`, type: 'MADE_FROM', from: widget, to: GADGET, properties: { linkId: `L-${index}`, recordId: TEXT } }));
const searchModel = searchModelOf([...widgets, GADGET], () => undefined, links);

/** The rows of an expansion after the cursor the gate holds, in the order the statement reads them (the greater relationship ID first), as many as the row limit. */
function expandAnswer(call: ExecuteCall): ExecuteOutcome {
  const rows = call.parameters['relTypes'] !== undefined && JSON.stringify(call.parameters['relTypes']) === JSON.stringify(['SEEN']) ? seenRows : leafRows;
  const cursor = call.parameters['cursor'];
  const after = typeof cursor === 'object' && cursor !== null && 'id' in cursor ? String(cursor.id) : undefined;
  const ordered = [...rows].sort((first, second) => (first.id < second.id ? 1 : -1));
  return { status: 'rows', rows: ordered.filter((row) => after === undefined || row.id < after).slice(0, call.rowLimit) };
}

interface Rig {
  readonly executor: TestExecutor;
  readonly events: AuditEvent[];
  readonly clock: { now: number };
  readonly policy: { version: string };
  readonly store: { down: boolean };
  readonly runnerOf: (who?: Principal, scope?: { sourceId?: string; mask?: boolean }, signal?: AbortSignal) => { resume: NonNullable<AskRunner['resume']>; first: AskRunner['run'] };
  readonly dataStatements: () => ExecuteCall[];
}

function rig(): Rig {
  const first = mapping.sources[0];
  if (first === undefined) throw new Error('the mapping has no source');
  const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (call.templateId === 'entity-load') return Promise.resolve(entityRows(plainNode(['Hub'], { hubId: 'H-1' })));
    if (call.templateId === EXPAND_NEIGHBORS_ID) return Promise.resolve(expandAnswer(call));
    return searchModel(call);
  };
  const executor = new TestExecutor(withSchema(() => schemaAnswer(mapping.sources.flatMap((source) => onlineIndexesOf(source)).filter((_, index, all) => all.indexOf(all[index] as never) === index)), respond));
  const events: AuditEvent[] = [];
  const clock = { now: NOW };
  const policy = { version: 'v1' };
  const store = { down: false };
  const defaults = communitySeams();
  const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = {
    policy: defaults.policy,
    coordinator: defaults.coordinator,
    audit: { record: (event) => (events.push(event), Promise.resolve()) },
    readAudit: { record: (event) => (store.down ? Promise.reject(new Error('the store is down')) : (events.push(event), Promise.resolve())) },
  };
  const parts = assembleGate({ mapping, seams, executor, logger: { warn: () => undefined }, clock: () => clock.now, policyVersion: () => policy.version, referenceKeys: TEST_REFERENCE_KEYS });
  const access = createSourceAccess({ mapping, seams, logger: { warn: () => undefined } });
  const entitiesReader = createEntityReader({ gate: parts.gate, mapping, access });
  const expansions = createExpandService({ gate: parts.gate, mapping, access, entities: entitiesReader, rankedReads: { check: () => Promise.resolve() }, now: () => new Date(clock.now) });
  const searching = createSearchService({ gate: parts.gate, mapping, access, indexes: parts.indexes, references: TEST_REFERENCE_KEYS, clock: () => clock.now });
  const unused = { run: () => Promise.reject(new Error('not used by a resume')) } as never;
  const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions, derivedNeighbors: unused, edges: unused, searching, paths: unused, savedRuns: unused, fileQueries: unused, mapping });
  return {
    executor,
    events,
    clock,
    policy,
    store,
    runnerOf: (who = LOCAL_PRINCIPAL, scope = {}, signal) => {
      const runner = factory({ principal: who, traceId: 'trace-1', ...(signal === undefined ? {} : { signal }) })({ sourceId: scope.sourceId ?? 'demo', mask: scope.mask ?? false });
      if (runner.resume === undefined) throw new Error('the runner has no resume');
      return { resume: runner.resume, first: runner.run };
    },
    dataStatements: () => executor.calls.filter((call) => call.templateId !== 'schema-indexes'),
  };
}

const ref = { entityType: 'hub', stableId: 'H-1' };
const expandParams = (extra: Record<string, unknown> = {}) => ({ ref, neighborTypes: ['leaf'], relTypes: ['LINKED'], direction: 'out', limit: 2, ...extra });
const searchParams = { entityTypes: ['widget'], text: TEXT };
const expandResume = (cursor: string, params: Record<string, unknown> = expandParams()): AskResumeInput => ({ templateId: 'expand', params, resume: { cursor } }) as AskResumeInput;
const searchResume = (group: 'exact' | 'related' | 'evidence', cursor: string): AskResumeInput => ({ templateId: 'search', params: searchParams, resume: { group, cursor } }) as AskResumeInput;

/** The first page of the expansion through the runner, and the cursor it gave for the neighbor type. */
async function firstExpansion(rigged: Rig, params: Record<string, unknown> = expandParams(), scope: { sourceId?: string; mask?: boolean } = {}, who: Principal = LOCAL_PRINCIPAL): Promise<{ response: ExpandResponse; cursor: string }> {
  const run = await rigged.runnerOf(who, scope).first({ templateId: 'expand', params });
  if (run.status !== 'ok' || run.result.templateId !== 'expand') throw new Error('the first page was not read');
  const cursor = run.result.result.pages[0]?.nextCursor;
  if (cursor === undefined) throw new Error('the first page has no next page');
  return { response: run.result.result, cursor };
}

const idsOf = (run: AskResumeRun): string[] => {
  if (run.status !== 'ok' || run.result.templateId !== 'expand') throw new Error('not an expansion page');
  return run.result.result.nodes.map((node) => node.ref.stableId).filter((id) => id !== ref.stableId);
};
const firstIds = (response: ExpandResponse): string[] => response.nodes.map((node) => node.ref.stableId).filter((id) => id !== ref.stableId);

describe('the next page of an expansion through the runner', () => {
  it('reads every neighbor once over the pages, with the count labelled and the page bounded', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    expect(firstIds(first.response)).toHaveLength(2);
    const second = await rigged.runnerOf().resume(expandResume(first.cursor));
    expect(second.status).toBe('ok');
    const secondIds = idsOf(second);
    expect(secondIds).toHaveLength(2);
    const next = second.status === 'ok' && second.result.templateId === 'expand' ? second.result.result.pages[0]?.nextCursor : undefined;
    expect(next).toBeDefined();
    const third = await rigged.runnerOf().resume(expandResume(next ?? ''));
    const thirdIds = idsOf(third);
    expect(thirdIds).toHaveLength(1);
    expect([...firstIds(first.response), ...secondIds, ...thirdIds].sort()).toEqual(['l0', 'l1', 'l2', 'l3', 'l4']);
    const page = third.status === 'ok' && third.result.templateId === 'expand' ? third.result.result.pages[0] : undefined;
    expect(page?.nextCursor).toBeUndefined();
  });

  it('gives the next page at another page size when the limit changes, as the limit is not bound by the cursor', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    const second = await rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ limit: 1 })));
    expect(idsOf(second)).toHaveLength(1);
    expect(idsOf(second)).not.toContain(firstIds(first.response)[0]);
  });

  it.each([
    ['a type of the input that the cursor was not issued for', { neighborTypes: ['other'], relTypes: undefined }],
  ])('refuses before any data read: %s', async (_name, extra) => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    rigged.executor.calls.length = 0;
    const run = await rigged.runnerOf().resume(expandResume(first.cursor, expandParams(extra)));
    expect(run).toMatchObject({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
    expect(rigged.dataStatements().filter((call) => call.templateId === EXPAND_NEIGHBORS_ID)).toEqual([]);
  });

  it('refuses a resume of an input that is not strict: two neighbor types, another template, a key it does not name, an empty cursor', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    rigged.executor.calls.length = 0;
    const runner = rigged.runnerOf();
    const inputs = [
      expandResume(first.cursor, expandParams({ neighborTypes: ['leaf', 'other'] })),
      { templateId: 'entity', params: { ref }, resume: { cursor: first.cursor } },
      { templateId: 'expand', params: expandParams(), resume: { cursor: first.cursor, query: 'MATCH (n) RETURN n' } },
      { templateId: 'expand', params: expandParams(), resume: { cursor: '' } },
      { templateId: 'expand', params: expandParams(), resume: { cursor: first.cursor }, query: 'MATCH (n) RETURN n' },
    ];
    for (const input of inputs) expect(await runner.resume(input as never)).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(rigged.executor.calls).toEqual([]);
    expect(askResumeInputSchema.safeParse(inputs[0]).success).toBe(false);
  });

  it('refuses a cursor for a neighbor type the input does not name as ASK_INTENT_INVALID, before any data read', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    rigged.executor.calls.length = 0;
    // the input names the type `other`, and the cursor the service is given is the one of `leaf` under that name, which only the binding can tell apart
    const run = await rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ neighborTypes: ['other'], relTypes: ['MET'] })));
    expect(run.status).toBe('refused');
    expect(rigged.dataStatements().filter((call) => call.templateId === EXPAND_NEIGHBORS_ID)).toEqual([]);
  });
});

describe('the next page of a search group through the runner', () => {
  async function firstSearch(rigged: Rig) {
    const run = await rigged.runnerOf().first({ templateId: 'search', params: searchParams });
    if (run.status !== 'ok' || run.result.templateId !== 'search') throw new Error('the search was not read');
    return run.result.result;
  }

  const idsOfPage = (group: 'exact' | 'related' | 'evidence', page: SearchResult): string[] =>
    group === 'exact' ? page.exact.map((node) => node.ref.stableId) : group === 'related' ? page.related.hits.map((hit) => hit.node.ref.stableId) : storedHits(page.evidence.hits).map((hit) => hit.supports.stableId);

  it.each(['exact', 'related', 'evidence'] as const)('reads the next page of the %s group with the same text: none of the first page again, a lower-bound count while more remain', async (group) => {
    const rigged = rig();
    const first = await firstSearch(rigged);
    const cursor = group === 'exact' ? first.exactNextCursor : group === 'related' ? first.related.nextCursor : first.evidence.nextCursor;
    expect(cursor).toBeDefined();
    const run = await rigged.runnerOf().resume(searchResume(group, cursor ?? ''));
    if (run.status !== 'ok' || run.result.templateId !== 'search-more') throw new Error('not a search page');
    const page = searchMoreResultSchema.parse(run.result.result);
    expect(page.group).toBe(group);
    const held = idsOfPage(group, first);
    const next = page.group === 'exact' ? page.nodes.map((node) => node.ref.stableId) : page.group === 'related' ? page.hits.map((hit) => hit.node.ref.stableId) : storedHits(page.hits).map((hit) => hit.supports.stableId);
    expect(held.length).toBeGreaterThan(0);
    expect(next.length).toBeGreaterThan(0);
    expect(next.filter((id) => held.includes(id))).toEqual([]);
    // 61 matches over pages of 25: the second page still has a next one, so its count is a lower bound that carries the hits of the first
    expect(page.nextCursor).toBeDefined();
    expect(page.count.quality).toBe('lowerBound');
    expect('value' in page.count ? page.count.value : 0).toBeGreaterThan(held.length);
  });

  it('takes no references for the related group and refuses a group that is not a paged one', async () => {
    const rigged = rig();
    const first = await firstSearch(rigged);
    rigged.executor.calls.length = 0;
    const runner = rigged.runnerOf();
    const withRefs = { templateId: 'search', params: searchParams, resume: { group: 'related', cursor: first.related.nextCursor ?? 'x', exactRefs: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }] } };
    expect(await runner.resume(withRefs as never)).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(await runner.resume(searchResume('startsWith' as never, 'v1.a.b'))).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(await runner.resume({ templateId: 'search', params: searchParams } as never)).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(rigged.executor.calls).toEqual([]);
  });
});

describe('a cursor that was not issued to this caller for this read', () => {
  const refusedAs = (run: AskResumeRun, name = 'the cursor') => expect(run, name).toMatchObject({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });

  it('is refused with CURSOR_INVALIDATED and no data statement, for each way it can differ, and the one it was issued for still resumes (a canary)', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    const sameOk = async (): Promise<void> => {
      expect((await rigged.runnerOf().resume(expandResume(first.cursor))).status).toBe('ok');
    };
    await sameOk();
    const search = await rigged.runnerOf().first({ templateId: 'search', params: searchParams });
    if (search.status !== 'ok' || search.result.templateId !== 'search') throw new Error('the search was not read');
    const exactCursor = search.result.result.exactNextCursor ?? '';
    const relatedCursor = search.result.result.related.nextCursor ?? '';
    const other: Principal = { ...LOCAL_PRINCIPAL, id: 'someone-else' };
    const cases: [string, () => Promise<AskResumeRun>][] = [
      ['a forged cursor', () => rigged.runnerOf().resume(expandResume(`${first.cursor}x`))],
      ['an invented cursor', () => rigged.runnerOf().resume(expandResume('v1.invented.cursor'))],
      ['another actor', () => rigged.runnerOf(other).resume(expandResume(first.cursor))],
      ['another source of the same pack', () => rigged.runnerOf(LOCAL_PRINCIPAL, { sourceId: 'demo2' }).resume(expandResume(first.cursor))],
      ['another mask', () => rigged.runnerOf(LOCAL_PRINCIPAL, { mask: true }).resume(expandResume(first.cursor))],
      ['another entity', () => rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ ref: { entityType: 'hub', stableId: 'H-2' } })))],
      ['other relationship types', () => rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ relTypes: ['SEEN'] })))],
      ['another direction', () => rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ direction: 'both' })))],
      ['another window', () => rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ window: { days: 7 } })))],
      ['an expansion cursor on a search group', () => rigged.runnerOf().resume(searchResume('exact', first.cursor))],
      ['a search cursor on an expansion', () => rigged.runnerOf().resume(expandResume(exactCursor))],
      ['a related cursor on the exact group', () => rigged.runnerOf().resume(searchResume('exact', relatedCursor))],
    ];
    for (const [name, attempt] of cases) {
      rigged.executor.calls.length = 0;
      refusedAs(await attempt(), name);
      expect(rigged.dataStatements(), name).toEqual([]);
    }
  });

  it('is refused when its time has passed, and when the policy version changed', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    rigged.clock.now += THIRTY_MINUTES + 1;
    rigged.executor.calls.length = 0;
    refusedAs(await rigged.runnerOf().resume(expandResume(first.cursor)));
    expect(rigged.dataStatements()).toEqual([]);
    rigged.clock.now = NOW;
    const again = await firstExpansion(rigged);
    rigged.policy.version = 'v2';
    rigged.executor.calls.length = 0;
    refusedAs(await rigged.runnerOf().resume(expandResume(again.cursor)));
    expect(rigged.dataStatements()).toEqual([]);
  });

  it('is refused across a UTC midnight for a windowed expansion', async () => {
    const rigged = rig();
    rigged.clock.now = Date.UTC(2026, 11, 4, 23, 59, 0);
    const first = await firstExpansion(rigged, expandParams({ window: { days: 3 } }));
    rigged.clock.now = Date.UTC(2026, 11, 5, 0, 1, 0);
    rigged.executor.calls.length = 0;
    refusedAs(await rigged.runnerOf().resume(expandResume(first.cursor, expandParams({ window: { days: 3 } }))));
    expect(rigged.dataStatements().filter((call) => call.templateId === EXPAND_NEIGHBORS_ID)).toEqual([]);
  });

  it('writes one refused event and no value for each refusal, and says nothing that tells a forged cursor from a differently bound one', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    rigged.events.length = 0;
    const forged = await rigged.runnerOf().resume(expandResume(`${first.cursor}x`));
    const bound = await rigged.runnerOf(LOCAL_PRINCIPAL, { mask: true }).resume(expandResume(first.cursor));
    expect(forged).toEqual(bound);
    const refused = rigged.events.filter((event) => event.result === 'refused');
    expect(refused).toHaveLength(2);
    expect(JSON.stringify(refused)).not.toContain(first.cursor);
  });
});

describe('a resumed read whose audit event cannot be stored', () => {
  it('is refused with AUDIT_UNAVAILABLE and returns no page, for an expansion and for a search group', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    const search = await rigged.runnerOf().first({ templateId: 'search', params: searchParams });
    if (search.status !== 'ok' || search.result.templateId !== 'search') throw new Error('the search was not read');
    rigged.store.down = true;
    const expansion = await rigged.runnerOf().resume(expandResume(first.cursor)).then((outcome) => outcome as unknown, (error: unknown) => error);
    expect(expansion).toMatchObject({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
    const group = await rigged.runnerOf().resume(searchResume('exact', search.result.result.exactNextCursor ?? '')).then((outcome) => outcome as unknown, (error: unknown) => error);
    expect(group).toMatchObject({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
  });
});

describe('a resumed read the caller stops', () => {
  it('ends with the request signal and returns no page after it', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    const controller = new AbortController();
    controller.abort();
    const outcome = await rigged.runnerOf(LOCAL_PRINCIPAL, {}, controller.signal).resume(expandResume(first.cursor)).then((outcome) => outcome as unknown, (error: unknown) => error);
    expect(outcome).not.toMatchObject({ status: 'ok' });
  });
});
