import type { ExpandResponse, GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from '../api/client.js';
import { createExpandStore } from '../api/expand-store.js';
import { createPreviewStore } from '../api/preview-store.js';
import { purgeWhenUnsavedLeft } from '../api/purge-on-mask-change.js';
import { createEntityReadStore } from '../inspector/entity-read.js';
import { fakeClient } from '../api/fake-client.js';
import { createBannerController } from '../banner/banner-controller.js';
import { bindBannerToInvestigation } from '../banner/bind-investigation.js';
import { openEntity } from '../investigations/open-flow.js';
import { investigationOf, knowing, nodeOf, openedOf } from '../investigations/test-data.js';
import { createClientState, type ClientState } from './client-state.js';
import { elementKey } from './keys.js';
import { workspaceOf } from './investigation-state.js';

const SOURCE = 'source-a';
const VIEWER = { principalId: 'principal-1', mask: false, viewOnly: true };
const OWNER = { principalId: 'principal-1', mask: false, viewOnly: false };
const ask = (stableId: string) => ({ sourceId: SOURCE, entity: { sourceId: SOURCE, entityType: 'kind-a', stableId } });
const entity = (stableId: string) => nodeOf(SOURCE, 'kind-a', stableId);
const lookup = async (request: Parameters<ReturnType<typeof fakeClient>['lookupEntity']>[0]): Promise<ApiResult<GraphNode>> => ({ ok: true, value: entity('ref' in request ? request.ref.stableId : request.value.value) });
const open = (client: ReturnType<typeof fakeClient>, state: ClientState, id: string) => openEntity(client, state, ask(id), VIEWER);
const held = (state: ClientState) => state.loadedGraph().nodes.map((node) => node.ref.stableId);

describe('one unsaved workspace after another on the same source', () => {
  it('drops an expansion that answers after its workspace was replaced', async () => {
    let answer: (value: ApiResult<ExpandResponse>) => void = () => undefined;
    const client = fakeClient({ lookupEntity: lookup, expandNeighbors: () => new Promise((resolve) => (answer = resolve)) });
    const state = createClientState();
    await open(client, state, 'A-1');
    const store = createExpandStore(client, state, () => 'principal-1');
    const asked = store.expand(entity('A-1').ref, ['kind-a']);
    await open(client, state, 'A-2');
    answer({ ok: true, value: { ref: entity('A-1').ref, pageSize: 25, nodes: [entity('A-1'), entity('A-3')], edges: [], pages: [], warnings: [] } });
    expect(await asked).toBe('stale');
    expect(held(state)).toEqual(['A-2']);
  });

  it('empties the banner of the workspace that was left', async () => {
    const client = fakeClient({ lookupEntity: lookup });
    const state = createClientState();
    await open(client, state, 'A-1');
    const banner = createBannerController();
    let cleared = 0;
    bindBannerToInvestigation(state, { ...banner, clear: () => void (cleared += 1) });
    await open(client, state, 'A-2');
    expect(cleared).toBeGreaterThan(0);
  });

  it('keeps no result of a workspace that was replaced', async () => {
    const client = fakeClient({ lookupEntity: lookup });
    const state = createClientState();
    for (const id of ['A-1', 'A-2', 'A-3']) {
      await open(client, state, id);
      state.putResult({ sourceId: SOURCE, principalId: 'principal-1', policyVersion: 'v', filterHash: 'f', params: `expanded-${id}`, mask: false }, { sourceId: SOURCE, nodes: [entity(`${id}-b`)], edges: [] });
      const { resultKeys, nodeRefs } = state.investigation.getState();
      state.setLoaded([...resultKeys, { sourceId: SOURCE, principalId: 'principal-1', policyVersion: 'v', filterHash: 'f', params: `expanded-${id}`, mask: false }], [...nodeRefs, entity(`${id}-b`).ref], []);
    }
    expect(state.server.getState().results.size).toBe(2);
    expect(held(state)).toEqual(['A-3', 'A-3-b']);
  });

  it('keeps the results of an investigation set aside when the unsaved workspace after it goes', async () => {
    const saved = { investigation: investigationOf('0192f000-0000-7000-8000-0000000000b1', SOURCE, 'kind-a', 'A-9'), node: entity('A-9') };
    const { client } = knowing([saved], { lookupEntity: lookup, openInvestigation: async () => ({ ok: true, value: openedOf(saved.investigation, saved.node) }) });
    const state = createClientState();
    await openEntity(client, state, ask('A-9'), OWNER);
    await open(client, state, 'A-1');
    await open(client, state, 'A-2');
    expect(state.resume(saved.investigation.id, false)).toBe('resumed');
    expect(held(state)).toEqual(['A-9']);
    expect(state.server.getState().results.size).toBe(1);
  });
});

describe('a request made in a workspace that was left', () => {
  const unavailable = { ok: false as const, failure: { code: 'SOURCE_UNAVAILABLE' as const, message: 'x', retryable: true, traceId: 't' } };
  const at = (state: ClientState) => () => String(workspaceOf(state.investigation.getState()));

  it('sends nothing when the retry of its failed expansion is pressed afterwards', async () => {
    let sent = 0;
    const client = fakeClient({ lookupEntity: lookup, expandNeighbors: async () => ((sent += 1), unavailable) });
    const state = createClientState();
    await open(client, state, 'A-1');
    const retries: (() => void)[] = [];
    const store = createExpandStore(client, state, () => 'principal-1', (_failure, _sourceId, retry) => (retries.push(retry), true));
    await store.expand(entity('A-1').ref, ['kind-a']);
    await open(client, state, 'A-2');
    retries[0]?.();
    await Promise.resolve();
    expect(sent).toBe(1);
    expect(held(state)).toEqual(['A-2']);
  });

  it('keeps the retry of a saved investigation while an unsaved workspace comes and goes', async () => {
    let sent = 0;
    const saved = { investigation: investigationOf('0192f000-0000-7000-8000-0000000000b1', SOURCE, 'kind-a', 'A-9'), node: entity('A-9') };
    const { client } = knowing([saved], { lookupEntity: lookup, openInvestigation: async () => ({ ok: true, value: openedOf(saved.investigation, saved.node) }), expandNeighbors: async () => ((sent += 1), unavailable) });
    const state = createClientState();
    await openEntity(client, state, ask('A-9'), OWNER);
    const store = createExpandStore(client, state, () => 'principal-1');
    await store.expand(entity('A-9').ref, ['kind-a']);
    await open(client, state, 'A-1');
    await open(client, state, 'A-2');
    expect(state.resume(saved.investigation.id, false)).toBe('resumed');
    expect(store.of(entity('A-9').ref).status).toBe('failed');
    await store.retry(entity('A-9').ref);
    expect(sent).toBe(2);
  });

  it('takes the note of an expansion away with its workspace', async () => {
    const client = fakeClient({ lookupEntity: lookup });
    const state = createClientState();
    await open(client, state, 'A-1');
    const store = createExpandStore(client, state, () => 'principal-1');
    store.report('Nothing new');
    await open(client, state, 'A-2');
    expect(store.notes.getState()).toEqual([]);
  });

  it('shows no failure of its preview over the next one, and its retry does nothing', async () => {
    let answer: () => void = () => undefined;
    let sent = 0;
    const client = fakeClient({ lookupEntity: lookup, previewExpansion: () => ((sent += 1), new Promise((resolve) => (answer = () => resolve(unavailable)))) });
    const state = createClientState();
    await open(client, state, 'A-1');
    const retries: (() => void)[] = [];
    const store = createPreviewStore(client, () => 'principal-1', (_failure, _sourceId, retry) => (retries.push(retry), true), undefined, at(state));
    store.forNode(entity('A-1').ref, false);
    await open(client, state, 'A-2');
    answer();
    await new Promise((done) => setTimeout(done, 0));
    expect(retries).toEqual([]);
    store.forNode(entity('A-2').ref, false);
    answer();
    await new Promise((done) => setTimeout(done, 0));
    expect(retries).toHaveLength(1);
    await open(client, state, 'A-3');
    retries[0]?.();
    await new Promise((done) => setTimeout(done, 0));
    expect(sent).toBe(2);
  });

  it('keeps none of its reads once an unsaved workspace is left', async () => {
    const client = fakeClient({ lookupEntity: lookup, getEntity: async (ref) => ({ ok: true, value: entity(ref.stableId) }) });
    const state = createClientState();
    await open(client, state, 'A-1');
    const reads = createEntityReadStore(client, () => 'principal-1', at(state));
    purgeWhenUnsavedLeft(state, [reads]);
    const read = reads.forEntity(entity('A-1').ref, false);
    await new Promise((done) => setTimeout(done, 0));
    expect(read.getState().phase).toBe('ready');
    await open(client, state, 'A-1');
    expect(read.getState().phase).toBe('idle');
  });
});

describe('an opening that fails over a graph already shown', () => {
  it.each([
    ['an entity that is not there', async (): Promise<ApiResult<GraphNode>> => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 't' } })],
    ['a source that is down', async (): Promise<ApiResult<GraphNode>> => ({ ok: false, failure: { code: 'SOURCE_UNAVAILABLE', message: 'x', retryable: true, traceId: 't' } })],
    ['a source that is refused', async (): Promise<ApiResult<GraphNode>> => ({ ok: false, failure: { code: 'ACCESS_DENIED', message: 'x', retryable: false, traceId: 't' } })],
    ['a network that is gone', async (): Promise<ApiResult<GraphNode>> => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } })],
    ['an answer of another source', async (): Promise<ApiResult<GraphNode>> => ({ ok: true, value: nodeOf('source-b', 'kind-a', 'A-2') })],
  ])('keeps what was shown after %s', async (_label, answer) => {
    const state = createClientState();
    await open(fakeClient({ lookupEntity: lookup }), state, 'A-1');
    const before = state.investigation.getState();
    expect(await open(fakeClient({ lookupEntity: answer }), state, 'A-2')).toMatchObject({ kind: 'failed' });
    expect(state.investigation.getState()).toBe(before);
    expect(held(state)).toEqual(['A-1']);
  });

  it('keeps what was shown when the opening is cancelled while the entity is read', async () => {
    const state = createClientState();
    await open(fakeClient({ lookupEntity: lookup }), state, 'A-1');
    const before = state.investigation.getState();
    const cancel = new AbortController();
    const client = fakeClient({
      lookupEntity: async (request) => {
        cancel.abort();
        return lookup(request);
      },
    });
    expect(await openEntity(client, state, ask('A-2'), VIEWER, cancel.signal)).toEqual({ kind: 'failed', failure: { code: 'ABORTED' } });
    expect(state.investigation.getState()).toBe(before);
    expect(state.loadedGraph().nodes.map((node) => elementKey(node.ref))).toEqual([elementKey(entity('A-1').ref)]);
  });
});
