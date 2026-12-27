import { MAX_READ_REFS, type EdgeRef, type ElementRef, type ReadRefsResponse, type StoredElements } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled, UnrecordedRules, UnreadTypeRules } from '../errors.js';
import type { ReadRefsCall, ReadRefsService } from '../graph/read-refs-service.js';
import type { Restriction } from '../mapping/narrow.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { checkCostOf, createReferenceCheck, createVisibleItems, ranOutOfTime, type SeenCall, type StoredItems, type VisibleItemsDeps } from './visible-items.js';

const restriction: Restriction = { entityTypes: ['vault'], relationshipTypes: [] };
const NOTHING_MISSING: ReadRefsResponse['missing'] = { entities: [], edges: [] };

const node = (id: string) => ({ t: 'person', id });
const nodesOf = (count: number) => Array.from({ length: count }, (_, index) => node(`P-${String(index)}`));
const contextOf = (nodes: ReturnType<typeof nodesOf>, edges: readonly { readonly id?: string; readonly ruleId?: string; readonly t: string }[] = []) => ({
  schemaVersion: 1 as const,
  loaded: { nodes, edges: edges.map((edge) => ({ ...edge, from: node('P-0'), to: node('P-1') })) },
  expansions: [],
  filters: { entityTypes: [], relTypes: [], time: null, properties: [] },
});
const items = (entities: number, edges: Parameters<typeof contextOf>[1] = []): StoredItems => ({ start: null, queryContext: contextOf(nodesOf(entities), edges) });
const storedEdges = (count: number) => Array.from({ length: count }, (_, index) => ({ t: 'KNOWS', id: `k${String(index)}` }));
const rules = (count: number) => Array.from({ length: count }, (_, index) => ({ t: 'KNOWS', ruleId: `rule-${String(index)}` }));

function reader(read: (call: ReadRefsCall) => Promise<ReadRefsResponse['missing']> = () => Promise.resolve(NOTHING_MISSING), options: { readonly now?: Restriction; readonly timeoutMs?: number; readonly signal?: AbortSignal; readonly confirm?: () => Promise<string> } = {}) {
  const views: unknown[] = [];
  const reads: ReadRefsCall[] = [];
  const access = {
    requireView: (asked: unknown) => {
      views.push(asked);
      return Promise.resolve({ policyVersion: 'v1', view: { restriction: options.now ?? restriction }, masksValues: () => false });
    },
    sourceVersion: options.confirm ?? (() => Promise.resolve('v1')),
  } as unknown as VisibleItemsDeps['access'];
  const readRefs: ReadRefsService = {
    read: async (call) => {
      reads.push(call);
      return { nodes: [], edges: [], missing: await read(call) };
    },
  };
  const visible = createVisibleItems({ access, readRefs, busyPauseMs: 1, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
  const failures: AppError[] = [];
  const of = (sets: readonly StoredItems[]) => visible({ sets, traceId: 'tr-1', principal: LOCAL_IDENTITY.principal, sourceId: 'demo', restriction, onUnchecked: (failure) => failures.push(failure), ...(options.signal === undefined ? {} : { signal: options.signal }) } satisfies SeenCall);
  const asked = async (stored: StoredItems) => (await of([stored]))[0];
  return { asked, of, views, reads, failures };
}

describe('the stored items read again for a person something is hidden from', () => {
  it('are asked in chunks as one request against the rate, under one deadline, of the decision the caller began with', async () => {
    const { asked, views, reads } = reader();
    await asked(items(MAX_READ_REFS * 2 + 50));
    expect(views).toEqual([expect.objectContaining({ rate: 'count', sourceId: 'demo' })]);
    expect(reads.map((call) => call.request.entities.length)).toEqual([MAX_READ_REFS, MAX_READ_REFS, 50]);
    expect(reads.map((call) => call.countRate)).toEqual([false, false, false]);
    expect(new Set(reads.map((call) => call.signal)).size).toBe(1);
    expect(reads.map((call) => call.plannedFrom)).toEqual(Array.from({ length: 3 }, () => ({ restriction, mask: false, policyVersion: 'v1' })));
  });

  it('names each distinct item once, and asks nothing where nothing is stored', async () => {
    const { asked, views, reads } = reader();
    await asked({ start: { entityType: 'person', stableId: 'P-0' }, queryContext: contextOf(nodesOf(2), [...storedEdges(1), ...storedEdges(1), ...rules(1)]) });
    expect(reads.map(({ request }) => [request.entities.length, request.edges.length, request.aggregates.length, request.derived.length])).toEqual([[2, 1, 0, 1]]);
    const empty = reader();
    await empty.asked({ start: null });
    expect([empty.views, empty.reads]).toEqual([[], []]);
    expect(views).toHaveLength(1);
  });

  it('tells what did not come back, a relationship of which goes with either end', async () => {
    const { asked } = reader(() => Promise.resolve({ entities: [{ sourceId: 'demo', entityType: 'person', stableId: 'P-1' }], edges: [] }));
    const seen = await asked(items(2, storedEdges(1)));
    if (seen === undefined || seen === 'withheld') throw new Error('the source answered');
    expect([seen.entity('person', 'P-0'), seen.entity('person', 'P-1')]).toEqual([true, false]);
    expect(seen.edge({ t: 'KNOWS', id: 'k0', from: node('P-0'), to: node('P-1') })).toBe(false);
  });

  it('asks for both ends of a relationship, one that nothing else names among them, and takes the relationship away with it', async () => {
    const gone = { sourceId: 'demo', entityType: 'person', stableId: 'P-1' };
    const { asked, reads } = reader((call) => Promise.resolve({ entities: call.request.entities.filter((ref) => ref.stableId === gone.stableId), edges: [] }));
    const seen = await asked(items(1, storedEdges(1)));
    if (seen === undefined || seen === 'withheld') throw new Error('the source answered');
    expect(reads.flatMap((call) => call.request.entities.map((ref) => ref.stableId))).toEqual(['P-0', 'P-1']);
    expect(seen.edge({ t: 'KNOWS', id: 'k0', from: node('P-0'), to: node('P-1') })).toBe(false);
  });

  it('reads several sets as one request, each item once', async () => {
    const { of, views, reads } = reader();
    const seen = await of([items(2), items(301)]);
    expect(seen.map((set) => set === 'withheld')).toEqual([false, false]);
    expect(views).toHaveLength(1);
    expect(reads.map((call) => call.request.entities.length)).toEqual([MAX_READ_REFS, MAX_READ_REFS, MAX_READ_REFS, 1]);
  });

  it('reads every item however many there are, asking only whether each is there', async () => {
    const { asked, reads } = reader();
    expect(await asked(items(1000, [...storedEdges(400), ...rules(150)]))).not.toBe('withheld');
    expect(reads).toHaveLength(10);
    expect(reads.every((call) => call.presenceOnly === true)).toBe(true);
    expect(reads.reduce((total, call) => total + call.request.edges.length + call.request.derived.length, 0)).toBe(550);
  });

  it('asks the entities in the order of their types, so that a chunk runs few statements', async () => {
    const { asked, reads } = reader();
    const nodes = Array.from({ length: MAX_READ_REFS * 2 }, (_, index) => ({ t: index % 2 === 0 ? 'person' : 'item', id: String(index) }));
    await asked({ start: null, queryContext: contextOf(nodes) });
    expect(reads.map((call) => [...new Set(call.request.entities.map((ref) => ref.entityType))])).toEqual([['item'], ['person']]);
  });

  it('asks a chunk that found the source busy again', async () => {
    let busy = 2;
    const { asked, reads, failures } = reader(() => (busy-- > 0 ? Promise.reject(new AppError('SOURCE_BUSY')) : Promise.resolve(NOTHING_MISSING)));
    expect(await asked(items(2))).not.toBe('withheld');
    expect([reads.length, failures]).toEqual([3, []]);
  });

  it('says the source is busy, not that time ran out, where it stays busy to the deadline', async () => {
    const { asked, failures } = reader(() => Promise.reject(new AppError('SOURCE_BUSY')), { timeoutMs: 20 });
    expect(await asked(items(2))).toBe('withheld');
    expect(failures.map((failure) => [failure.code, ranOutOfTime(failure)])).toEqual([['SOURCE_BUSY', false]]);
  });

  const noTime = () => new AppError('QUERY_TIMEOUT', { timeoutMs: 10_000 }, 'request-deadline');

  it('asks a chunk that one request had no time for in halves, and misses nothing of it', async () => {
    const answered: string[] = [];
    const { asked } = reader((call) => {
      const refs = [...call.request.entities.map((ref) => ref.stableId), ...call.request.edges.map((ref) => ('stableId' in ref ? ref.stableId : ''))];
      if (refs.length > 30) return Promise.reject(noTime());
      answered.push(...refs);
      return Promise.resolve(NOTHING_MISSING);
    });
    expect(await asked(items(MAX_READ_REFS + 1, storedEdges(MAX_READ_REFS)))).not.toBe('withheld');
    expect(new Set(answered).size).toBe(MAX_READ_REFS + 1 + MAX_READ_REFS);
    expect(answered).toHaveLength(new Set(answered).size);
  });

  it('gives up on one reference that one request has no time for', async () => {
    const { asked, reads, failures } = reader(() => Promise.reject(noTime()));
    expect(await asked(items(4))).toBe('withheld');
    expect(reads.map((call) => call.request.entities.length)).toEqual([4, 2, 1]);
    expect(failures.map((failure) => [failure.code, ranOutOfTime(failure)])).toEqual([['QUERY_TIMEOUT', false]]);
  });

  it('does not halve a chunk for a statement that ran past the source\'s own timeout', async () => {
    const { asked, reads } = reader(() => Promise.reject(new AppError('QUERY_TIMEOUT', { timeoutMs: 5000 })));
    expect(await asked(items(4))).toBe('withheld');
    expect(reads).toHaveLength(1);
  });

  it.each(['SOURCE_UNAVAILABLE', 'QUERY_TIMEOUT', 'QUERY_BUDGET_EXCEEDED'] as const)('are withheld after one read when it is refused with %s', async (code) => {
    const { asked, reads } = reader(() => Promise.reject(new AppError(code)));
    expect(await asked(items(MAX_READ_REFS * 3))).toBe('withheld');
    expect(reads).toHaveLength(1);
  });

  it('ends as cancelled when the request goes away, and starts no further read', async () => {
    const client = new AbortController();
    const { asked, reads } = reader(
      (call) =>
        new Promise((_resolve, reject) => {
          call.signal?.addEventListener('abort', () => reject(new RequestCancelled()));
          client.abort();
        }),
      { signal: client.signal },
    );
    await expect(asked(items(MAX_READ_REFS * 2))).rejects.toBeInstanceOf(RequestCancelled);
    expect(reads).toHaveLength(1);
  });

  it('reckons the cost of a check by the statements it would run', () => {
    expect(checkCostOf('demo', items(120), 50)).toBe(3 * 25);
    expect(checkCostOf('demo', items(2, [...storedEdges(60), ...rules(10)]), 50)).toBe(25 + 2 * 25 + 10 * 25);
    const aggregated = [{ t: 'KNOWS' }];
    expect(checkCostOf('demo', items(2, aggregated), 50)).toBe(25 + 25);
  });

  it.each(['AUDIT_UNAVAILABLE', 'CONFLICT', 'NOT_FOUND', 'RATE_LIMITED', 'INTERNAL_ERROR'] as const)('pass on a refusal with %s', async (code) => {
    const { asked } = reader(() => Promise.reject(new AppError(code)));
    await expect(asked(items(2))).rejects.toMatchObject({ code });
  });

  it.each(['unreadable-node', 'unreadable-edge', 'read-failed', 'read-cut'] as const)('count a record whose read is refused as %s as one that did not come back, and no other', async (reason) => {
    const asks = (call: ReadRefsCall) => call.request.entities.some((ref) => ref.stableId === 'P-3') || call.request.edges.some((ref) => 'stableId' in ref && ref.stableId === 'k2');
    const { asked, failures } = reader((call) => (asks(call) ? Promise.reject(new AppError('INTERNAL_ERROR', undefined, reason)) : Promise.resolve(NOTHING_MISSING)));
    const seen = await asked(items(8, storedEdges(4)));
    if (seen === undefined || seen === 'withheld') throw new Error('the source answered');
    expect(nodesOf(8).filter(({ id }) => !seen.entity('person', id))).toEqual([node('P-3')]);
    expect(storedEdges(4).filter(({ id }) => !seen.edge({ t: 'KNOWS', id, from: node('P-0'), to: node('P-1') })).map(({ id }) => id)).toEqual(['k2']);
    expect(failures).toEqual([]);
  });

  it('are withheld as the source’s failure where the deadline passes while no record can be read', async () => {
    const { asked, failures } = reader(() => new Promise((_resolve, reject) => setTimeout(() => reject(new AppError('INTERNAL_ERROR', undefined, 'read-failed')), 4)), { timeoutMs: 10 });
    expect(await asked(items(MAX_READ_REFS))).toBe('withheld');
    expect(failures.map((failure) => [failure.reason, ranOutOfTime(failure)])).toEqual([['read-failed', false]]);
  });

  it('are withheld when the deadline passes during a read', async () => {
    const { asked, failures } = reader((call) => new Promise((_resolve, reject) => call.signal?.addEventListener('abort', () => reject(new RequestCancelled()))), { timeoutMs: 5 });
    expect(await asked(items(2))).toBe('withheld');
    expect(failures.map(ranOutOfTime)).toEqual([true]);
  });

  it('are withheld when the deadline passes between two chunks, and the next is not asked', async () => {
    const { asked, reads } = reader(() => new Promise((resolve) => setTimeout(() => resolve(NOTHING_MISSING), 20)), { timeoutMs: 5 });
    expect(await asked(items(MAX_READ_REFS + 1))).toBe('withheld');
    expect(reads).toHaveLength(1);
  });

  describe('of a source this process may not serve by its type rules', () => {
    it.each([
      ['other rules are recorded', new UnrecordedRules()],
      ['the record cannot be read', new UnreadTypeRules()],
    ])('are not served withheld in place of a read refused because %s', async (_name, refusal) => {
      const { asked, failures } = reader(() => Promise.reject(refusal));
      await expect(asked(items(2))).rejects.toBe(refusal);
      expect(failures).toEqual([]);
    });

    it.each([
      ['the source cannot be reached', () => Promise.reject(new AppError('SOURCE_UNAVAILABLE'))],
      ['the deadline passes during a read', (call: ReadRefsCall): Promise<never> => new Promise((_resolve, reject) => call.signal?.addEventListener('abort', () => reject(new RequestCancelled())))],
    ])('are not served withheld either where %s and the rules then stop the source', async (_name, read) => {
      const refusal = new UnrecordedRules();
      const { asked, failures } = reader(read, { timeoutMs: 5, confirm: () => Promise.reject(refusal) });
      await expect(asked(items(2))).rejects.toBe(refusal);
      expect(failures).toEqual([]);
    });
  });

  it('are not read where the decision is another one than the caller began with', async () => {
    const { asked, reads } = reader(undefined, { now: { entityTypes: ['item', 'vault'], relationshipTypes: [] } });
    await expect(asked(items(2))).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(reads).toEqual([]);
  });
});

describe('copies that hold references, read again for a person something is hidden from', () => {
  const entity = (stableId: string): ElementRef => ({ sourceId: 'demo', entityType: 'person', stableId });
  const stored = (stableId: string): EdgeRef => ({ sourceId: 'demo', type: 'KNOWS', from: 'person', to: 'person', stableId });
  const derived = (from: string, to: string): EdgeRef => ({ sourceId: 'demo', derived: { ruleId: 'rule-1', from: entity(from), to: entity(to) } });
  const copy = (entities: readonly ElementRef[], relationships: readonly EdgeRef[] = []): StoredElements => ({ entities, relationships });

  function checker(read: (call: ReadRefsCall) => Promise<ReadRefsResponse['missing']> = () => Promise.resolve(NOTHING_MISSING), timeoutMs?: number) {
    const views: unknown[] = [];
    const reads: ReadRefsCall[] = [];
    const access = {
      requireView: (asked: unknown) => {
        views.push(asked);
        return Promise.resolve({ policyVersion: 'v1', view: { restriction }, masksValues: () => false });
      },
      sourceVersion: () => Promise.resolve('v1'),
    } as unknown as VisibleItemsDeps['access'];
    const readRefs: ReadRefsService = { read: async (call) => (reads.push(call), { nodes: [], edges: [], missing: await read(call) }) };
    const check = createReferenceCheck({ access, readRefs, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    const failures: AppError[] = [];
    return { of: (copies: readonly StoredElements[]) => check({ traceId: 'tr-1', principal: LOCAL_IDENTITY.principal, sourceId: 'demo', restriction, copies, onUnchecked: (failure) => failures.push(failure) }), views, reads, failures };
  }

  it('are read in one request, and each is checked only when everything it holds comes back', async () => {
    const { of, views, reads } = checker(() => Promise.resolve({ entities: [entity('P-2')], edges: [stored('k-2')] }));
    expect(await of([copy([entity('P-1')], [stored('k-1')]), copy([entity('P-1'), entity('P-2')]), copy([entity('P-1')], [stored('k-2')]), copy([])])).toEqual(['checked', 'unchecked', 'unchecked', 'unchecked']);
    expect(views).toEqual([expect.objectContaining({ rate: 'count' })]);
    expect(reads.map(({ request }) => [request.entities.length, request.edges.length])).toEqual([[2, 2]]);
  });

  it('are never checked where they hold no reference, since nothing was read for them', async () => {
    const { of, reads } = checker();
    expect(await of([copy([])])).toEqual(['unchecked']);
    expect(reads).toEqual([]);
  });

  it('need both ends of a derived edge, which its reference names', async () => {
    const { of, reads } = checker(() => Promise.resolve({ entities: [entity('P-9')], edges: [] }));
    expect(await of([copy([], [derived('P-1', 'P-9')])])).toEqual(['unchecked']);
    expect(reads.map(({ request }) => [request.entities.map((ref) => ref.stableId), request.derived.length])).toEqual([[['P-1', 'P-9'], 1]]);
  });

  it('are unchecked and never read where they hold something of another source, or more than the limits', async () => {
    const { of, reads, views } = checker();
    const tooMany = copy(Array.from({ length: 301 }, (_, index) => entity(`P-${String(index)}`)));
    expect(await of([copy([{ ...entity('P-1'), sourceId: 'other' }]), tooMany])).toEqual(['unchecked', 'unchecked']);
    expect([reads, views]).toEqual([[], []]);
  });

  it('are unchecked and never read where an end of an edge is of another source, the same element of this one beside it or not', async () => {
    const { of, reads, views } = checker();
    const other = { ...entity('P-9'), sourceId: 'other' };
    const aggregate: EdgeRef = { sourceId: 'demo', aggregate: { type: 'KNOWS', from: entity('P-1'), to: other } };
    const ruled: EdgeRef = { sourceId: 'demo', derived: { ruleId: 'rule-1', from: other, to: entity('P-1') } };
    expect(await of([copy([], [aggregate]), copy([entity('P-9')], [aggregate]), copy([], [ruled])])).toEqual(['unchecked', 'unchecked', 'unchecked']);
    expect([reads, views]).toEqual([[], []]);
  });

  it.each([
    ['SOURCE_UNAVAILABLE', 'unreachable'],
    ['SOURCE_BUSY', 'unreachable'],
    ['QUERY_TIMEOUT', 'unchecked'],
    ['QUERY_BUDGET_EXCEEDED', 'unchecked'],
  ] as const)('that hold anything are not checked after %s: %s', async (code, result) => {
    // a busy source is asked again until the deadline, so the deadline is short
    const { of } = checker(() => Promise.reject(new AppError(code)), 50);
    expect(await of([copy([entity('P-1')]), copy([])])).toEqual([result, 'unchecked']);
  });

  it('are asked again when the source was busy, and checked when it then answers', async () => {
    let asked = 0;
    const { of, reads } = checker(() => (asked += 1) === 1 ? Promise.reject(new AppError('SOURCE_BUSY')) : Promise.resolve(NOTHING_MISSING));
    expect(await of([copy([entity('P-1')])])).toEqual(['checked']);
    expect(reads).toHaveLength(2);
  });

  it('are unchecked when the deadline passes', async () => {
    const { of } = checker((call) => new Promise((_resolve, reject) => call.signal?.addEventListener('abort', () => reject(new RequestCancelled()))), 5);
    expect(await of([copy([entity('P-1')])])).toEqual(['unchecked']);
  });

  it('are cancelled when the client goes while the last read is out, whatever it then answers', async () => {
    const client = new AbortController();
    const access = { requireView: () => Promise.resolve({ policyVersion: 'v1', view: { restriction }, masksValues: () => false }) } as unknown as VisibleItemsDeps['access'];
    const readRefs: ReadRefsService = { read: async () => (client.abort(), { nodes: [], edges: [], missing: { entities: [entity('P-1')], edges: [] } }) };
    const asked = createReferenceCheck({ access, readRefs })({ traceId: 'tr-1', principal: LOCAL_IDENTITY.principal, sourceId: 'demo', restriction, copies: [copy([entity('P-1')])], signal: client.signal });
    await expect(asked).rejects.toBeInstanceOf(RequestCancelled);
  });

  const later = <T>(value: T, ms: number): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms));

  it.each([
    ['says something is gone', { entities: [entity('P-1')], edges: [] }],
    ['says everything comes back', NOTHING_MISSING],
  ])('have no answer when the last read answers after the deadline and %s', async (_name, missing) => {
    const { of, reads, failures } = checker(() => later(missing, 30), 5);
    expect(await of([copy([entity('P-1')]), copy([])])).toEqual(['unchecked', 'unchecked']);
    expect(failures.map((failure) => failure.code)).toEqual(['QUERY_TIMEOUT']);
    expect(reads).toHaveLength(1);
  });

  it.each(['AUDIT_UNAVAILABLE', 'CONFLICT', 'NOT_FOUND', 'RATE_LIMITED'] as const)('leave a refusal of %s as itself', async (code) => {
    const { of } = checker(() => Promise.reject(new AppError(code)));
    await expect(of([copy([entity('P-1')])])).rejects.toMatchObject({ code });
  });
});
