import { MAX_READ_REFS, type ReadRefsResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled } from '../errors.js';
import type { ReadRefsCall, ReadRefsService } from '../graph/read-refs-service.js';
import type { Restriction } from '../mapping/narrow.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { checkCostOf, createVisibleItems, ranOutOfTime, type SeenCall, type StoredItems, type VisibleItemsDeps } from './visible-items.js';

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

function reader(read: (call: ReadRefsCall) => Promise<ReadRefsResponse['missing']> = () => Promise.resolve(NOTHING_MISSING), options: { readonly now?: Restriction; readonly timeoutMs?: number; readonly signal?: AbortSignal } = {}) {
  const views: unknown[] = [];
  const reads: ReadRefsCall[] = [];
  const access = {
    requireView: (asked: unknown) => {
      views.push(asked);
      return Promise.resolve({ policyVersion: 'v1', view: { restriction: options.now ?? restriction }, masksValues: () => false });
    },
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
    expect(checkCostOf('demo', items(120), 50)).toBe(3 * 50);
    expect(checkCostOf('demo', items(2, [...storedEdges(60), ...rules(10)]), 50)).toBe(50 + 2 * 50 + 10 * 21);
    const aggregated = [{ t: 'KNOWS' }];
    expect(checkCostOf('demo', items(2, aggregated), 50)).toBe(50 + 40);
  });

  it.each(['AUDIT_UNAVAILABLE', 'CONFLICT', 'NOT_FOUND', 'RATE_LIMITED', 'INTERNAL_ERROR'] as const)('pass on a refusal with %s', async (code) => {
    const { asked } = reader(() => Promise.reject(new AppError(code)));
    await expect(asked(items(2))).rejects.toMatchObject({ code });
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

  it('are not read where the decision is another one than the caller began with', async () => {
    const { asked, reads } = reader(undefined, { now: { entityTypes: ['item', 'vault'], relationshipTypes: [] } });
    await expect(asked(items(2))).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(reads).toEqual([]);
  });
});
