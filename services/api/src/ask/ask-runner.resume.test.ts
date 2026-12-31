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
import { AppError, RequestCancelled } from '../errors.js';
import { createAskRunnerFactory } from './ask-runner.js';
import { versionedPolicy } from '../testing/versioned-policy.js';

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

/** One synthetic pack: its mapping, the entity the expansion starts from, and how its source answers; a second pack with other names proves nothing here reads a name of the first. */
interface Pack {
  readonly mapping: ReturnType<typeof parseMapping>;
  readonly anchor: ReturnType<typeof plainNode>;
  readonly respond: (call: ExecuteCall) => Promise<ExecuteOutcome> | ExecuteOutcome;
}

interface Rig {
  readonly executor: TestExecutor;
  /** The next expansion read waits for `release` and says it has started: a read in flight. */
  readonly hold: { release?: Promise<void>; started?: () => void };
  readonly expansions: ReturnType<typeof createExpandService>;
  readonly searching: ReturnType<typeof createSearchService>;
  readonly events: AuditEvent[];
  readonly clock: { now: number };
  readonly policy: { version: number };
  readonly store: { down: boolean };
  readonly runnerOf: (who?: Principal, scope?: { sourceId?: string; mask?: boolean }, signal?: AbortSignal, confirmPerson?: () => Promise<void>) => { resume: NonNullable<AskRunner['resume']>; first: AskRunner['run'] };
  readonly dataStatements: () => ExecuteCall[];
}

const packA: Pack = {
  mapping,
  anchor: plainNode(['Hub'], { hubId: 'H-1' }),
  respond: (call) => (call.templateId === EXPAND_NEIGHBORS_ID ? expandAnswer(call) : searchModel(call)),
};

function rig(pack: Pack = packA): Rig {
  const { mapping } = pack;
  const hold: Rig['hold'] = {};
  const respond = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (call.templateId === 'entity-load') return entityRows(pack.anchor);
    if (call.templateId === EXPAND_NEIGHBORS_ID && hold.release !== undefined) {
      hold.started?.();
      await hold.release;
      // as the adapter ends a read whose signal aborted while it was in flight
      if (call.signal?.aborted === true) return { status: 'cancelled' };
    }
    return pack.respond(call);
  };
  const executor = new TestExecutor(withSchema(() => schemaAnswer(mapping.sources.flatMap((source) => onlineIndexesOf(source)).filter((_, index, all) => all.indexOf(all[index] as never) === index)), respond));
  const events: AuditEvent[] = [];
  const clock = { now: NOW };
  const policy = { version: 1 };
  const store = { down: false };
  const defaults = communitySeams();
  const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'> = {
    policy: versionedPolicy(() => policy.version),
    coordinator: defaults.coordinator,
    audit: { record: (event) => (events.push(event), Promise.resolve()) },
    readAudit: { record: (event) => (store.down ? Promise.reject(new Error('the store is down')) : (events.push(event), Promise.resolve())) },
  };
  const parts = assembleGate({ mapping, seams, executor, logger: { warn: () => undefined }, clock: () => clock.now, referenceKeys: TEST_REFERENCE_KEYS });
  const access = createSourceAccess({ durableAudit: seams.audit, mapping, seams, logger: { warn: () => undefined } });
  const entitiesReader = createEntityReader({ gate: parts.gate, mapping, access });
  const expansions = createExpandService({ gate: parts.gate, access, entities: entitiesReader, rankedReads: { check: () => Promise.resolve() }, now: () => new Date(clock.now) });
  const searching = createSearchService({ gate: parts.gate, access, indexes: parts.indexes, references: TEST_REFERENCE_KEYS, clock: () => clock.now });
  const unused = { run: () => Promise.reject(new Error('not used by a resume')) } as never;
  const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions, derivedNeighbors: unused, edges: unused, searching, paths: unused, savedRuns: unused, fileQueries: unused, mapping, views: access });
  return {
    executor,
    hold,
    expansions,
    searching,
    events,
    clock,
    policy,
    store,
    runnerOf: (who = LOCAL_PRINCIPAL, scope = {}, signal, confirmPerson) => {
      const runner = factory({ principal: who, traceId: 'trace-1', ...(signal === undefined ? {} : { signal }), ...(confirmPerson === undefined ? {} : { confirmPerson }) })({ sourceId: scope.sourceId ?? 'demo', mask: scope.mask ?? false });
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

describe('the next page of a person whose access is lost since the first', () => {
  const lost = () => Promise.reject(new AppError('UNAUTHENTICATED'));

  it.each([
    ['an expansion', async (rigged: Rig) => expandResume((await firstExpansion(rigged)).cursor)],
    ['a search group', async (rigged: Rig) => {
      const run = await rigged.runnerOf().first({ templateId: 'search', params: searchParams });
      const cursor = run.status === 'ok' && run.result.templateId === 'search' ? run.result.result.exactNextCursor : undefined;
      if (cursor === undefined) throw new Error('the first page has no next page');
      return searchResume('exact', cursor);
    }],
  ])('sends the source nothing for the next page of %s', async (_name, nextOf) => {
    const rigged = rig();
    const next = await nextOf(rigged);
    rigged.executor.calls.length = 0;
    await expect(rigged.runnerOf(LOCAL_PRINCIPAL, {}, undefined, lost).resume(next)).rejects.toMatchObject({ name: 'ExtensionRefusal', code: 'UNAUTHENTICATED' });
    expect(rigged.executor.calls).toEqual([]);
    expect((await rigged.runnerOf().resume(next)).status).toBe('ok');
    expect(rigged.dataStatements().length).toBeGreaterThan(0);
  });
});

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
    ['a neighbor type the cursor was not issued for', { neighborTypes: ['other'], relTypes: undefined }],
    ['a neighbor type the cursor was not issued for, with the relationship type of that type', { neighborTypes: ['other'], relTypes: ['MET'] }],
  ])('refuses with CURSOR_INVALIDATED before any data read: %s. A cursor keyed to a type other than the one named cannot be built, as the runner keys the one cursor by the one type the input names', async (_name, extra) => {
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
    rigged.policy.version = 2;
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
    const expansion = await rigged.runnerOf().resume(expandResume(first.cursor));
    expect(expansion).toMatchObject({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
    const group = await rigged.runnerOf().resume(searchResume('exact', search.result.result.exactNextCursor ?? ''));
    expect(group).toMatchObject({ status: 'refused', refusal: { code: 'AUDIT_UNAVAILABLE' } });
  });
});

describe('a resumed read the caller stops', () => {
  it('ends with the request signal while the page is being read, and returns no page', async () => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    const controller = new AbortController();
    const reading = new Promise<void>((started) => (rigged.hold.started = started));
    let release: () => void = () => undefined;
    rigged.hold.release = new Promise<void>((resolve) => (release = resolve));
    rigged.events.length = 0;
    const pending = rigged.runnerOf(LOCAL_PRINCIPAL, {}, controller.signal).resume(expandResume(first.cursor));
    const ended = expect(pending).rejects.toBeInstanceOf(RequestCancelled);
    await reading;
    controller.abort(new Error('stopped by the caller'));
    release();
    await ended;
    expect(rigged.events.filter((event) => event.action === 'graph.expand').map((event) => event.result)).toEqual(['failed']);
  });
});

/** The audit events of one next page, whichever way it was asked for. */
describe('the audit of a resumed read', () => {
  const eventsOf = async (asRunner: boolean): Promise<AuditEvent[]> => {
    const rigged = rig();
    const first = await firstExpansion(rigged);
    rigged.events.length = 0;
    if (asRunner) await rigged.runnerOf().resume(expandResume(first.cursor));
    else await rigged.expansions.expand({ traceId: 'trace-1', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, ...ref, relTypes: ['LINKED'], neighborTypes: ['leaf'], direction: 'out', limit: 2, cursors: { leaf: first.cursor } });
    return rigged.events;
  };

  it('is the event the manual route writes for the same page, for an expansion', async () => {
    const viaRunner = await eventsOf(true);
    expect(viaRunner.length).toBeGreaterThan(0);
    expect(viaRunner).toEqual(await eventsOf(false));
    expect(JSON.stringify(viaRunner)).not.toContain('H-1');
  });

  it('is the event the manual route writes for the same page, for a search group', async () => {
    const eventsOfGroup = async (asRunner: boolean): Promise<AuditEvent[]> => {
      const rigged = rig();
      const search = await rigged.runnerOf().first({ templateId: 'search', params: searchParams });
      if (search.status !== 'ok' || search.result.templateId !== 'search') throw new Error('the search was not read');
      const cursor = search.result.result.exactNextCursor ?? '';
      rigged.events.length = 0;
      if (asRunner) await rigged.runnerOf().resume(searchResume('exact', cursor));
      else await rigged.searching.more({ traceId: 'trace-1', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: TEXT, entityTypes: ['widget'], group: 'exact', cursor });
      return rigged.events;
    };
    const viaRunner = await eventsOfGroup(true);
    expect(viaRunner.length).toBeGreaterThan(0);
    expect(viaRunner).toEqual(await eventsOfGroup(false));
    expect(JSON.stringify(viaRunner)).not.toContain(TEXT);
  });
});

describe('a second pack with other names', () => {
  const people = [
    { type: 'person', label: 'Person', stable_id: 'personId' },
    { type: 'crate', label: 'Crate', stable_id: 'crateId' },
    { type: 'bundle', label: 'Bundle', stable_id: 'bundleId' },
    { type: 'asset', label: 'Asset', stable_id: 'assetId', search: ['assetId', 'alias'] },
  ];
  const owns = [{ type: 'OWNS', from: 'person', to: 'crate', stable_id: 'ownsId', observed_at: 'seenAt' }, { type: 'HOLDS', from: 'person', to: 'bundle' }];
  const second = parseMapping(fileOf(baseSource({ id: 'demo', entities: people, relationships: owns })), 'neburyx.yaml');
  const person = plainNode(['Person'], { personId: 'P-1' }, 'e-person');
  const crate = (index: number) => plainNode(['Crate'], { crateId: `cr${index}` }, `e-cr${index}`);
  const rows = Array.from({ length: LEAVES }, (_, index) => ({ a: person, m: crate(index), rel: plainRelationship('OWNS', person, crate(index), { ownsId: `o${index}` }, `own-${index}`), phase: 2, ts: null, id: `o${index}`, rtype: 'OWNS', dir: 'out', ntype: 'crate', flag: null, members: null, first: null }));
  const assets: StoredNode[] = Array.from({ length: MATCHES }, (_, index) => ({ elementId: `4:a:${index}`, label: 'Asset', properties: { assetId: `A-${index}`, alias: TEXT } }));
  const assetModel = searchModelOf(assets);
  const pack: Pack = {
    mapping: second,
    anchor: person,
    respond: (call) => {
      if (call.templateId !== EXPAND_NEIGHBORS_ID) return assetModel(call);
      const cursor = call.parameters['cursor'];
      const after = typeof cursor === 'object' && cursor !== null && 'id' in cursor ? String(cursor.id) : undefined;
      const ordered = [...rows].sort((first, other) => (first.id < other.id ? 1 : -1));
      return { status: 'rows', rows: ordered.filter((row) => after === undefined || row.id < after).slice(0, call.rowLimit) };
    },
  };
  const params = (extra: Record<string, unknown> = {}) => ({ ref: { entityType: 'person', stableId: 'P-1' }, neighborTypes: ['crate'], relTypes: ['OWNS'], direction: 'out', limit: 2, ...extra });

  it('reads the next page of an expansion, and refuses a cursor that was not issued for it', async () => {
    const rigged = rig(pack);
    const run = await rigged.runnerOf().first({ templateId: 'expand', params: params() });
    if (run.status !== 'ok' || run.result.templateId !== 'expand') throw new Error('the first page was not read');
    const held = run.result.result;
    const cursor = held.pages[0]?.nextCursor ?? '';
    const next = await rigged.runnerOf().resume({ templateId: 'expand', params: params(), resume: { cursor } } as AskResumeInput);
    if (next.status !== 'ok' || next.result.templateId !== 'expand') throw new Error('the next page was not read');
    const ids = (nodes: ExpandResponse['nodes']) => nodes.map((node) => node.ref.stableId).filter((id) => id !== 'P-1');
    expect(ids(next.result.result.nodes)).toHaveLength(2);
    expect(ids(next.result.result.nodes).filter((id) => ids(held.nodes).includes(id))).toEqual([]);
    rigged.executor.calls.length = 0;
    for (const attempt of [`${cursor}x`, 'v1.invented.cursor']) expect(await rigged.runnerOf().resume({ templateId: 'expand', params: params(), resume: { cursor: attempt } } as AskResumeInput)).toMatchObject({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
    expect(await rigged.runnerOf().resume({ templateId: 'expand', params: params({ neighborTypes: ['bundle'], relTypes: undefined }), resume: { cursor } } as AskResumeInput)).toMatchObject({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
    expect(rigged.dataStatements().filter((call) => call.templateId === EXPAND_NEIGHBORS_ID)).toEqual([]);
  });

  it('reads the next page of a search group, and refuses a forged cursor', async () => {
    const rigged = rig(pack);
    const first = await rigged.runnerOf().first({ templateId: 'search', params: { entityTypes: ['asset'], text: TEXT } });
    if (first.status !== 'ok' || first.result.templateId !== 'search') throw new Error('the search was not read');
    const cursor = first.result.result.exactNextCursor ?? '';
    const input = (value: string) => ({ templateId: 'search', params: { entityTypes: ['asset'], text: TEXT }, resume: { group: 'exact', cursor: value } }) as AskResumeInput;
    const next = await rigged.runnerOf().resume(input(cursor));
    if (next.status !== 'ok' || next.result.templateId !== 'search-more') throw new Error('the next page was not read');
    expect(next.result.result.group).toBe('exact');
    expect(await rigged.runnerOf().resume(input(`${cursor}x`))).toMatchObject({ status: 'refused', refusal: { code: 'CURSOR_INVALIDATED' } });
  });
});

describe('a set of services that cannot read the next page of a search group', () => {
  it('has no resume at all, so the runner never offers one it cannot answer', () => {
    const unused = { run: () => Promise.reject(new Error('not used')) } as never;
    const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions: unused, derivedNeighbors: unused, edges: unused, searching: { search: () => Promise.reject(new Error('not used')) }, paths: unused, savedRuns: unused, fileQueries: unused, mapping, views: unused });
    expect(factory({ principal: LOCAL_PRINCIPAL, traceId: 't' })({ sourceId: 'demo', mask: false }).resume).toBeUndefined();
  });
});
