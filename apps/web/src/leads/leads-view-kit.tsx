import { act, render } from '@testing-library/react';
import { vi } from 'vitest';
import type { AgentRunResultResponse, ElementRefs, GraphNode, ReadRefsResponse, SourceProfile } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import type { RunViewEntryName } from '../agent-run/run-view-entries.js';
import { ProfileProvider } from '../canvas/profile-context.js';
import { testProfile } from '../dev/test-profile.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import type { InvestigationRecord } from '../state/investigation-state.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { edge, key, node, result } from '../state/test-data.js';
import { me, staticProfile } from '../test-utils.js';
import { RUN_ID, SOURCE } from './leads-test-kit.js';
import { LeadsBody, LeadsFoot } from './leads-view.js';

const INVESTIGATION = 'inv-1';

export const RECORD: InvestigationRecord = { title: 'Synthetic case', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } };

export const ok = <T,>(value: T): ApiResult<T> => ({ ok: true, value });

/** A read by references that returns every entity and stored relationship asked for, an entity titled by its stable ID and a relationship from e-1 to e-2, under the mask asked. */
export const readsAll = (titles: Readonly<Record<string, string>> = {}) =>
  vi.fn<ApiClient['readRefs']>(async (request) => {
    const titled = (stableId: string): GraphNode => {
      const shown = node(SOURCE, stableId);
      return { ...shown, display: { ...shown.display, title: titles[stableId] ?? stableId, ...(request.mask === true ? { masked: true } : {}) } };
    };
    const asked = request as ElementRefs;
    return ok<ReadRefsResponse>({
      nodes: asked.entities.map((ref) => titled(ref.stableId)),
      edges: asked.edges.map((ref) => edge(SOURCE, ref.stableId, 'e-1', 'e-2')),
      missing: { entities: [], edges: [] },
    });
  });

export interface Rig {
  readonly state: ClientState;
  readonly client: ApiClient;
  readonly open: ReturnType<typeof vi.fn<(name: RunViewEntryName) => void>>;
  readonly view: ReturnType<typeof render>;
  /** Draws the tab again as the run panel does when the session's mask changes. */
  readonly remask: (mask: boolean) => void;
}

/** The state of an open investigation on the synthetic source, with the named entities and relationships drawn on the canvas. */
export function stateWith(drawnIds: readonly string[] = [], record: InvestigationRecord = RECORD, drawnEdges: ReadonlyArray<readonly [string, string, string]> = []): ClientState {
  const state = createClientState();
  const loaded = result(SOURCE, drawnIds, drawnEdges);
  const resultKey = key(SOURCE);
  state.show({ id: INVESTIGATION, sourceId: SOURCE, record, resultKeys: [resultKey], nodeRefs: loaded.nodes.map((each) => each.ref), edgeRefs: loaded.edges.map((each) => each.ref) }, [
    { key: resultKey, result: loaded },
  ]);
  return state;
}

export const drawnCount = (state: ClientState): { readonly nodes: number; readonly edges: number } => {
  const graph = state.loadedGraph();
  return { nodes: graph.nodes.length, edges: graph.edges.length };
};

export async function settle(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 12; round += 1) await Promise.resolve();
  });
}

/** The Leads tab body and its foot, as the run panel mounts them, over a client the test supplies. */
export async function renderLeads(
  answer: AgentRunResultResponse | ApiClient['getAgentRunResult'],
  {
    state = stateWith(),
    readRefs = readsAll(),
    offered = ['leads'] as readonly RunViewEntryName[],
    mask = false,
    profile,
  }: { readonly state?: ClientState; readonly readRefs?: ApiClient['readRefs']; readonly offered?: readonly RunViewEntryName[]; readonly mask?: boolean; readonly profile?: SourceProfile } = {},
): Promise<Rig> {
  const getAgentRunResult: ApiClient['getAgentRunResult'] = typeof answer === 'function' ? answer : async () => ok(answer);
  const client = fakeClient({ getAgentRunResult, readRefs, getMe: async () => ok(me()) });
  const shell = createShellData(client);
  const open = vi.fn<(name: RunViewEntryName) => void>();
  const body = (shownMask: boolean) => (
    <>
      <LeadsBody investigationId={INVESTIGATION} runId={RUN_ID} mask={shownMask} offered={offered} open={open} />
      <div data-testid="foot">
        <LeadsFoot />
      </div>
    </>
  );
  const tree = (shownMask: boolean) => (
    <ApiClientProvider client={client}>
      <ShellDataProvider store={shell}>
        <ClientStateProvider state={state}>{profile === undefined ? body(shownMask) : <ProfileProvider store={staticProfile(SOURCE, profile)}>{body(shownMask)}</ProfileProvider>}</ClientStateProvider>
      </ShellDataProvider>
    </ApiClientProvider>
  );
  const view = render(tree(mask));
  await settle();
  return { state, client, open, view, remask: (next) => view.rerender(tree(next)) };
}

export const canvasKeyOf = (stableId: string): string => elementKey(node(SOURCE, stableId).ref);
export const canvasEdgeKeyOf = (stableId: string, from: string, to: string): string => edgeKey(edge(SOURCE, stableId, from, to).ref);

/** A profile that names the test entity type `Type A`. */
export function namedProfile(): SourceProfile {
  const profile = testProfile(SOURCE, ['type-a']);
  return { ...profile, entityTypes: profile.entityTypes.map((each) => ({ ...each, displayName: 'Type A' })) };
}
