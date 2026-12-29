// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import type { DegreePreview, DerivedNeighborsResponse, EdgeDetail, ElementRef, MeResponse, StoredEdgeRef } from '@neburyx/contracts';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { RendererProvider } from '../canvas/renderer-context.js';
import { useEdgeReadStore } from '../evidence/edge-read.js';
import { useRecent } from '../home/recent-context.js';
import { useEntityRead } from '../inspector/entity-read.js';
import { appRoutes } from '../routes.js';
import { createShellData } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { aiStatus, builtInKeyBindings, me, stubFactory } from '../test-utils.js';
import { KeyBindingsProvider } from '../workspace/key-binding-registry.js';
import { useCoverageStoreWhenProvided } from '../workspace/coverage-context.js';
import { useDerivedStoreWhenProvided } from '../workspace/derived-context.js';
import { usePreviewStore } from '../workspace/preview-context.js';
import { listItemOf, listOf, investigationOf, INVESTIGATION_A, nodeOf } from './test-data.js';

afterEach(cleanup);

const REF: ElementRef = { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' };
const EDGE: StoredEdgeRef = { sourceId: 'source-a', type: 'LINKS', from: 'kind-a', to: 'kind-a', stableId: 'rel-1' };
const listed = (sourceId: string) => ({ sourceId, viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true });

/** The application's routes for a signed-in person, with a page of the test's own inside them that reads one thing into each store held outside the client state. */
async function holding() {
  let sources = ['source-a', 'source-b'];
  let answering = true;
  const never = new Promise<never>(() => undefined);
  const record = (): MeResponse => me({ identityMode: 'user_based', sources: sources.map(listed) });
  // only that each read was answered is looked at, so the bodies asserted to their types are stubs
  const client: ApiClient = fakeClient({
    getMe: async () => ({ ok: true, value: record() }),
    getAiStatus: async () => ({ ok: true, value: aiStatus({}) }),
    getSources: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    previewExpansion: async () => ({ ok: true, value: {} as DegreePreview }),
    derivedNeighbors: async () => ({ ok: true, value: { results: [{ ruleId: 'rule-1', nodes: [], edges: [] }] } as unknown as DerivedNeighborsResponse }),
    getEdge: async () => ({ ok: true, value: {} as EdgeDetail }),
    graphCoverage: async () => ({ ok: true, value: { notRetrieved: { quality: 'unknown', scope: 'not-retrieved' }, uncounted: 0 } }),
    // nothing is answered once the source is lost, so what is held afterwards can only be what was kept
    getEntity: async () => (answering ? { ok: true, value: nodeOf(REF.sourceId, REF.entityType, REF.stableId) } : never),
    listInvestigations: async () => (answering ? { ok: true, value: listOf([listItemOf(investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'))]) } : never),
  });
  const shell = createShellData(client);
  const state = createClientState();
  const routes = appRoutes(client, state, undefined, shell);
  const probed: { current?: ReturnType<typeof useStores> } = {};
  function useStores() {
    return { previews: usePreviewStore(), derived: useDerivedStoreWhenProvided(), edges: useEdgeReadStore(), coverage: useCoverageStoreWhenProvided(), recent: useRecent(), entity: useEntityRead(REF, false) };
  }
  function Probe() {
    probed.current = useStores();
    return null;
  }
  routes.find((route) => route.path === '/')?.children?.push({ path: '/held-reads', element: <Probe /> });
  render(
    <ClientStateProvider state={state}>
      <KeyBindingsProvider registry={builtInKeyBindings()}>
        <RendererProvider createRenderer={stubFactory().create}>
          <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/held-reads'] })} />
        </RendererProvider>
      </KeyBindingsProvider>
    </ClientStateProvider>,
  );
  await act(async () => undefined);
  const stores = () => {
    const { current } = probed;
    if (current?.derived === undefined || current.edges === undefined || current.coverage === undefined) throw new Error('the stores are not provided');
    return { ...current, derived: current.derived, edges: current.edges, coverage: current.coverage };
  };
  const { previews, derived, edges, coverage, recent } = stores();
  let counted: ReturnType<typeof coverage.forGraph>;
  await act(async () => {
    previews.forNode(REF, false).reload();
    derived.forNode(REF, false).reload();
    edges.forEdge(EDGE, false).reload();
    counted = coverage.forGraph({ sourceId: 'source-a', mask: false, previewAnswers: 0, entities: [{ ref: REF, loadedRelationships: 0, loadedQuality: 'exact' }] });
    counted?.reload();
    recent.ensure({});
  });
  return {
    held: {
      previews: () => previews.held(REF, false) !== undefined,
      derived: () => derived.held(REF, 'rule-1') !== undefined,
      'entity reads': () => stores().entity.node !== undefined,
      'relationship reads': () => edges.held(EDGE, false) !== undefined,
      coverage: () => counted?.getState().phase === 'ready',
      'recent entries': () => recent.getState().list.phase === 'ready',
    },
    async lose(sourceId: string): Promise<void> {
      answering = false;
      sources = sources.filter((source) => source !== sourceId);
      await act(async () => shell.getState().reloadMe());
    },
  };
}

describe('the reads the application holds outside the client state, once the record no longer names a source', () => {
  it.each(['previews', 'derived', 'entity reads', 'relationship reads', 'coverage', 'recent entries'] as const)('drops the %s', async (store) => {
    const h = await holding();
    expect(h.held[store]()).toBe(true);
    await h.lose('source-a');
    expect(h.held[store]()).toBe(false);
  });
});
