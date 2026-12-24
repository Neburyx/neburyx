import { MAX_READ_REFS, type ReadRefsResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError, RequestCancelled } from '../errors.js';
import type { ReadRefsCall, ReadRefsService } from '../graph/read-refs-service.js';
import type { Restriction } from '../mapping/narrow.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { createVisibleItems, type SeenCall, type StoredItems, type VisibleItemsDeps } from './visible-items.js';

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

function reader(read: (call: ReadRefsCall) => Promise<ReadRefsResponse['missing']> = () => Promise.resolve(NOTHING_MISSING), options: { readonly now?: Restriction; readonly timeoutMs?: number } = {}) {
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
  const visible = createVisibleItems({ access, readRefs, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) });
  const of = (sets: readonly StoredItems[]) => visible({ sets, traceId: 'tr-1', principal: LOCAL_IDENTITY.principal, sourceId: 'demo', restriction } satisfies SeenCall);
  const asked = async (stored: StoredItems) => (await of([stored]))[0];
  return { asked, of, views, reads };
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

  it.each([
    ['entities', items(301)],
    ['relationships', items(2, storedEdges(301))],
    ['aggregates and derived edges', items(2, rules(101))],
  ])('are withheld, with nothing read, past the limit of %s', async (_kind, stored) => {
    const { asked, views, reads } = reader();
    expect(await asked(stored)).toBe('withheld');
    expect([views, reads]).toEqual([[], []]);
  });

  it('reads several sets as one request, each item once, and judges each set against the limits on its own', async () => {
    const { of, views, reads } = reader();
    const [first, second, third] = await of([items(2), items(3), items(301)]);
    expect([first === 'withheld', second === 'withheld', third]).toEqual([false, false, 'withheld']);
    expect(views).toHaveLength(1);
    expect(reads.map((call) => call.request.entities.length)).toEqual([3]);
  });

  it('are read at the limits', async () => {
    const { asked, reads } = reader();
    expect(await asked(items(300, [...storedEdges(300), ...rules(100)]))).not.toBe('withheld');
    expect(reads).toHaveLength(3);
  });

  it.each(['SOURCE_UNAVAILABLE', 'SOURCE_BUSY', 'QUERY_TIMEOUT', 'QUERY_BUDGET_EXCEEDED'] as const)('are withheld when a read is refused with %s', async (code) => {
    const { asked } = reader(() => Promise.reject(new AppError(code)));
    expect(await asked(items(2))).toBe('withheld');
  });

  it.each(['AUDIT_UNAVAILABLE', 'CONFLICT', 'NOT_FOUND', 'RATE_LIMITED', 'INTERNAL_ERROR'] as const)('pass on a refusal with %s', async (code) => {
    const { asked } = reader(() => Promise.reject(new AppError(code)));
    await expect(asked(items(2))).rejects.toMatchObject({ code });
  });

  it('are withheld when the deadline passes during a read', async () => {
    const { asked } = reader((call) => new Promise((_resolve, reject) => call.signal?.addEventListener('abort', () => reject(new RequestCancelled()))), { timeoutMs: 5 });
    expect(await asked(items(2))).toBe('withheld');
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
