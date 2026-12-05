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
const edge = (type: string, id: string) => ({ ref: edgeRef('a', id, 'link-a', 'type-a', type), from: anchor, to: ref('a', type, `${type}-${id}`), type: 'link-a', direction: 'out' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] });
const count = { value: 1, quality: 'unknown' as const, scope: 'x' };
const pageOf = (neighborType: string, over: { readonly nextCursor?: string; readonly nextPageWithheld?: true }) => ({ neighborType, returned: 1, hasMore: true, matchingTotal: count, ...over });
const answer = (pages: ExpandResponse['pages']): ExpandResponse => ({ ref: { sourceId: 'a', entityType: 'type-a', stableId: 'n1' }, pageSize: 25, nodes: [nodeOf('type-a', 'n1'), ...pages.map((page) => nodeOf(page.neighborType, `${page.neighborType}-1`))], edges: pages.map((page) => edge(page.neighborType, '1')), pages, warnings: [] });

function rig(pages: ExpandResponse['pages']) {
  const asked: { cursors?: Record<string, string>; neighborTypes: string[] }[] = [];
  const client = fakeClient({
    expandNeighbors: (body) => {
      asked.push({ neighborTypes: body.neighborTypes, ...(body.cursors === undefined ? {} : { cursors: body.cursors }) });
      return Promise.resolve<ApiResult<ExpandResponse>>({ ok: true, value: answer(pages) });
    },
  });
  const state = createClientState();
  loadGraph(state, [nodeOf('type-a', 'n1')], []);
  return { asked, store: createExpandStore(client, state, () => 'person') };
}

describe('an expansion page whose next page was withheld', () => {
  it('is marked withheld, and asking for its next page sends nothing: no cursor and no first read', async () => {
    const { asked, store } = rig([pageOf('kind-b', { nextPageWithheld: true })]);
    await store.expand(anchor, ['kind-b']);
    expect(store.of(anchor).types.get('kind-b')).toMatchObject({ hasMore: true, cursor: undefined, withheld: true });
    expect(await store.loadMore(anchor, 'kind-b')).toBe('held');
    expect(asked).toHaveLength(1);
  });

  it('still pages the other neighbor type with its own cursor', async () => {
    const { asked, store } = rig([pageOf('kind-b', { nextPageWithheld: true }), pageOf('kind-c', { nextCursor: 'v1.c.m' })]);
    await store.expand(anchor, ['kind-b', 'kind-c']);
    await store.loadMore(anchor, 'kind-c');
    expect(asked[1]).toEqual({ neighborTypes: ['kind-c'], cursors: { 'kind-c': 'v1.c.m' } });
    expect(store.of(anchor).types.get('kind-b')?.withheld).toBe(true);
  });

  it('is not marked for a page with a cursor, which pages as before', async () => {
    const { asked, store } = rig([pageOf('kind-b', { nextCursor: 'v1.c.m' })]);
    await store.expand(anchor, ['kind-b']);
    expect(store.of(anchor).types.get('kind-b')?.withheld).toBeUndefined();
    await store.loadMore(anchor, 'kind-b');
    expect(asked[1]?.cursors).toEqual({ 'kind-b': 'v1.c.m' });
  });

  it('starts a new first read, never a cursor, when the type is narrowed', async () => {
    const { asked, store } = rig([pageOf('kind-b', { nextPageWithheld: true })]);
    await store.expand(anchor, ['kind-b']);
    await store.load(anchor, { first: ['kind-b'], more: [], relTypes: ['link-a'], refinement: undefined });
    expect(asked).toHaveLength(2);
    expect(asked[1]?.cursors).toBeUndefined();
  });
});
