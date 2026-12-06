import type { ExpandResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { edgeRef, node, ref } from '../state/test-data.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import type { ApiResult } from './client.js';
import { createExpandStore } from './expand-store.js';
import { fakeClient } from './fake-client.js';

const anchor = ref('a', 'type-a', 'n1');
const nodeOf = (type: string, id: string) => ({ ...node('a', id), ref: ref('a', type, id), display: { title: id, type } });
const count = { value: 1, quality: 'unknown' as const, scope: 'x' };
const pageOf = (neighborType: string, over: { readonly nextCursor?: string; readonly nextPageWithheld?: true; readonly pageIndex?: number }) => ({ neighborType, returned: 1, hasMore: true, matchingTotal: count, ...over });
const answer = (pages: ExpandResponse['pages']): ExpandResponse => ({
  ref: { sourceId: 'a', entityType: 'type-a', stableId: 'n1' },
  pageSize: 25,
  nodes: [nodeOf('type-a', 'n1'), ...pages.map((page) => nodeOf(page.neighborType, `${page.neighborType}-1`))],
  edges: pages.map((page) => ({ ref: edgeRef('a', `e-${page.neighborType}`, 'link-a', 'type-a', page.neighborType), from: anchor, to: ref('a', page.neighborType, `${page.neighborType}-1`), type: 'link-a', direction: 'out' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] })),
  pages,
  warnings: [],
} as unknown as ExpandResponse);

function rig(answers: (call: number) => ExpandResponse['pages']) {
  let calls = 0;
  const client = fakeClient({
    expandNeighbors: () => Promise.resolve<ApiResult<ExpandResponse>>({ ok: true, value: answer(answers(calls++)) }),
  });
  const state = createClientState();
  loadGraph(state, [nodeOf('type-a', 'n1')], []);
  return { store: createExpandStore(client, state, () => 'person') };
}

describe('the page index of a neighbor type', () => {
  it('is kept as the API gave it, for each type, and is absent when the answer gave none', async () => {
    const { store } = rig(() => [pageOf('kind-b', { nextPageWithheld: true, pageIndex: 2 }), pageOf('kind-c', { nextCursor: 'v1.c.m', pageIndex: 1 }), pageOf('kind-d', { nextCursor: 'v1.d.m' })]);
    await store.expand(anchor, ['kind-b', 'kind-c', 'kind-d']);
    const types = store.of(anchor).types;
    expect(types.get('kind-b')?.pageIndex).toBe(2);
    expect(types.get('kind-c')?.pageIndex).toBe(1);
    expect(types.get('kind-d')?.pageIndex).toBeUndefined();
  });

  it('follows the page of each answer: a page loaded with the cursor replaces it, and a new first read replaces it', async () => {
    const { store } = rig((call) => [pageOf('kind-b', { nextCursor: 'v1.c.m', pageIndex: [1, 2, 1][call] })]);
    await store.expand(anchor, ['kind-b']);
    expect(store.of(anchor).types.get('kind-b')?.pageIndex).toBe(1);
    await store.loadMore(anchor, 'kind-b');
    expect(store.of(anchor).types.get('kind-b')?.pageIndex).toBe(2);
    await store.load(anchor, { first: ['kind-b'], more: [], relTypes: ['link-a'], refinement: undefined });
    expect(store.of(anchor).types.get('kind-b')?.pageIndex).toBe(1);
  });

  it('is not replaced by an older answer that arrives after a newer one', async () => {
    const waiting: ((value: ApiResult<ExpandResponse>) => void)[] = [];
    const client = fakeClient({ expandNeighbors: () => new Promise<ApiResult<ExpandResponse>>((resolve) => waiting.push(resolve)) });
    const state = createClientState();
    loadGraph(state, [nodeOf('type-a', 'n1')], []);
    const store = createExpandStore(client, state, () => 'person');
    const older = store.expand(anchor, ['kind-b']);
    const newer = store.load(anchor, { first: ['kind-b'], more: [], relTypes: ['link-a'], refinement: undefined });
    await Promise.resolve();
    waiting[1]?.({ ok: true, value: answer([pageOf('kind-b', { nextCursor: 'v1.c.m', pageIndex: 1 })]) });
    await newer;
    waiting[0]?.({ ok: true, value: answer([pageOf('kind-b', { nextCursor: 'v1.c.m', pageIndex: 7 })]) });
    await older;
    expect(store.of(anchor).types.get('kind-b')?.pageIndex).toBe(1);
  });
});
