import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { agentCheckedListResponseSchema, savedCheckedListResponseSchema, type AgentCheckedListItem } from '@neburyx/contracts';
import { createCheckedList } from '../agent-run/checked-list-view.js';
import { SavedListPanel } from '../agent-run/saved-list-view.js';
import { RUN_ID } from '../agent-run/agent-test-kit.js';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { CanvasCommandsProvider } from '../canvas/canvas-commands.js';
import { entityKey, leadOf, resultOf, SOURCE } from '../leads/leads-test-kit.js';
import { useLeads } from '../leads/use-leads.js';
import { ScreeningPanel } from '../screening/screening-panel.js';
import { SCREENING_COPY } from '../screening/copy.js';
import { element, ID, result } from '../screening/screening-fixtures.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createStore } from '../state/store.js';
import { node, ref } from '../state/test-data.js';
import { NotesSection } from '../summary/notes-section.js';
import { heldRecord, OTHER_ALLOWANCE, TAGS, under } from './held-kit.js';
import type { HeldUnder } from './held-made.js';

afterEach(cleanup);

const settle = async (): Promise<void> => {
  for (let round = 0; round < 5; round += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};

const version = { plan: 'look-for-me:3c9e1f0a1b2c3d4e5f607182' };
const ITEMS: readonly AgentCheckedListItem[] = [{ checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, label: 'Pattern one', state: 'completed', figures: [] }];
const LIST = agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: version.plan, counts: { completed: 1 }, items: ITEMS });
const SAVED = savedCheckedListResponseSchema.parse({ savedAt: '2026-12-03T22:14:00.000Z', saverName: 'Saver One', runShortId: RUN_ID.slice(0, 8), list: LIST });
const NOTES = {
  entries: [{ tokenId: 'tok-1', label: 'AI-drafted', model: 'stub-model', generatedAt: '2026-11-15T10:00:00.000Z', sentences: [{ text: 'ent-1 is linked to the same source.', citations: [{ kind: 'entity', ref: ref('a', 'type-a', 'ent-1'), title: 'ent-1', type: 'type-a' }] }], coverage: '2 shown · 0 not yet retrieved (exact)' }],
  skipped: [],
};

interface Surface {
  readonly name: string;
  readonly sourceId: string;
  /** Mounts the surface over a server that answers every read under `tags`, and says whether the reply is on screen. */
  mount(state: ReturnType<typeof createClientState>, within: (children: ReactNode) => ReactNode, tags: HeldUnder): () => boolean;
}

const draw = (client: ApiClient, state: ReturnType<typeof createClientState>, within: (children: ReactNode) => ReactNode, children: ReactNode) =>
  render(
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>{within(<CanvasCommandsProvider>{children}</CanvasCommandsProvider>)}</ClientStateProvider>
    </ApiClientProvider>,
  );

const SURFACES: readonly Surface[] = [
  {
    name: 'a screening result',
    sourceId: 'a',
    mount(state, within, tags) {
      state.presentation.openScreening(ID);
      draw(fakeClient({ readScreening: async () => ({ ok: true, value: under(result([element('ent-1')]), tags) }) }), state, within, <ScreeningPanel onClose={() => undefined} />);
      return () => screen.queryByText(SCREENING_COPY.noMatch, { exact: false }) !== null;
    },
  },
  {
    name: 'the AI notes',
    sourceId: 'a',
    mount(state, within, tags) {
      draw(fakeClient({ readAiNotes: async () => ({ ok: true, value: under(NOTES, tags) as never }) }), state, within, <NotesSection copies={0} sourceId="a" request={1} />);
      return () => screen.queryByText(/is linked to the same source/) !== null;
    },
  },
  {
    name: 'a saved checked list',
    sourceId: 'a',
    mount(state, within, tags) {
      const binding = { view: createStore(true), client: { getSavedCheckedList: async () => ({ ok: true as const, value: under(SAVED, tags) }) }, now: () => new Date('2026-12-07T23:30:00.000Z') };
      draw(fakeClient({}), state, within, <SavedListPanel binding={binding as never} />);
      return () => screen.queryByText('Pattern one') !== null;
    },
  },
  {
    name: 'the checked list of a run',
    sourceId: 'a',
    mount(state, within, tags) {
      const { body: Body } = createCheckedList({ getAgentRunCheckedList: async () => ({ ok: true, value: under(LIST, tags) }) } as never);
      draw(fakeClient({}), state, within, <Body investigationId="inv-1" runId={RUN_ID} mask={false} />);
      return () => screen.queryByText('Pattern one') !== null;
    },
  },
  {
    name: 'the leads of a run',
    sourceId: SOURCE,
    mount(state, within, tags) {
      const client = fakeClient({
        getAgentRunResult: async () => ({ ok: true, value: under(resultOf([leadOf(1, [entityKey('e-1')])]), tags) }),
        readRefs: async (request) => ({ ok: true, value: { nodes: request.entities.map((entity) => node(SOURCE, entity.stableId)), edges: [], missing: { entities: [], edges: [] } } }),
      });
      const { result: leads } = renderHook(() => useLeads({ investigationId: 'inv-1', runId: RUN_ID, mask: false }), {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <ApiClientProvider client={client}>
            <ClientStateProvider state={state}>{within(children)}</ClientStateProvider>
          </ApiClientProvider>
        ),
      });
      return () => leads.current.state.kind === 'ready';
    },
  },
];

async function arrange(surface: Surface) {
  const state = createClientState();
  state.bindSource(surface.sourceId);
  state.show({ id: 'inv-1', sourceId: surface.sourceId, record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  const record = heldRecord(state, { sourceId: surface.sourceId });
  await record.readAgain();
  return { state, record };
}

describe.each(SURFACES)('$name as its reply arrives', (surface) => {
  it('is drawn under the access the record gives', async () => {
    const { state, record } = await arrange(surface);
    const shown = surface.mount(state, record.within, TAGS);
    await settle();
    expect(shown()).toBe(true);
  });

  it('is not drawn when it was made under other access', async () => {
    const { state, record } = await arrange(surface);
    const shown = surface.mount(state, record.within, OTHER_ALLOWANCE);
    await settle();
    expect(shown()).toBe(false);
  });

  it('is not drawn while the record cannot be read', async () => {
    const { state, record } = await arrange(surface);
    record.fail();
    await record.readAgain();
    const shown = surface.mount(state, record.within, TAGS);
    await settle();
    expect(shown()).toBe(false);
  });
});
