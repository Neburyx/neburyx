import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SummaryResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { AGGREGATE_REFS_WAIT_MS } from '../api/read-wait.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { edge, key, node, ref } from '../state/test-data.js';
import { bindSummaryPanel } from '../summary/summary-binder.js';
import { createPanelRegistry, type PanelEntry } from '../workspace/panel-registry.js';
import { HELD_TRY_AGAIN, UNCHECKED_LINE } from './copy.js';
import { heldRecord, TAGS, under } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
  vi.useRealTimers();
});

const EDGE = edge('a', 'rel-1', 'ent-1', 'ent-2');
const FROM = { sourceId: 'a', entityType: 'type-a', stableId: 'ent-1' };
const TO = { sourceId: 'a', entityType: 'type-a', stableId: 'ent-2' };
const many = <T,>(length: number, make: (index: number) => T): T[] => Array.from({ length }, (_, index) => make(index));
// the first is the relationship that is loaded
const stored = (count: number) => many(count, (index) => ({ ...EDGE.ref, stableId: `rel-${index + 1}` }));
const derived = (count: number) => many(count, (index) => ({ sourceId: 'a', derived: { ruleId: `rule-${index}`, from: FROM, to: TO } }));
const aggregates = (count: number) => many(count, (index) => ({ sourceId: 'a', aggregate: { type: `kind-${index}`, from: FROM, to: TO } }));

const draftCiting = (refs: readonly object[]): SummaryResponse =>
  ({
    status: 'ok',
    sentences: [{ text: 'ent-1 and ent-2 are linked.', cites: ['e0'], storable: true }],
    citations: refs.map((cited, index) => ({ key: `e${index}`, kind: 'relationship', ref: cited })),
    coverage: { retrieval: '2 shown', summary: 'The draft cites 1 of the 3 shown elements' },
    removedCount: 0,
    sent: 'n1 type-a ent-1',
    model: 'stub-model',
    calls: 1,
    summaryToken: 'tok',
  }) as unknown as SummaryResponse;

/** A person for whom a type is restricted, with a drafted summary on the page. */
async function drafted(refs: readonly object[]) {
  const state = createClientState();
  state.bindSource('a');
  const result = { sourceId: 'a', nodes: [node('a', 'ent-1'), node('a', 'ent-2')], edges: [EDGE] };
  const saved = { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' as const } };
  state.show({ id: 'inv-1', sourceId: 'a', record: saved, resultKeys: [key('a')], nodeRefs: [ref('a', 'type-a', 'ent-1'), ref('a', 'type-a', 'ent-2')], edgeRefs: [EDGE.ref] }, [{ key: key('a'), result }]);
  const record = heldRecord(state, { restricted: true });
  const reads = refReads();
  const signals: AbortSignal[] = [];
  const panels = createPanelRegistry();
  let registered: PanelEntry | undefined;
  unbind.push(bindSummaryPanel(state, { ...panels, register: (panel) => ((registered = panel), () => (registered = undefined)) }));
  let sent = 0;
  const readRefs: ApiClient['readRefs'] = (request, signal) => {
    if (signal !== undefined) signals.push(signal);
    return reads.readRefs(request);
  };
  const client = fakeClient({
    summarize: async () => {
      sent += 1;
      return { ok: true, value: under(draftCiting(refs), TAGS) };
    },
    readRefs,
  });
  draftSyncOf(state, client).adopt('inv-1', { version: 1, notes: null, basedOnViewId: null, writable: true });
  const Content = () => {
    const Panel = registered?.content;
    return Panel === undefined ? null : <Panel />;
  };
  let view: ReturnType<typeof render> | undefined;
  const open = async (): Promise<void> => {
    await act(async () => state.presentation.setSummaryOpen(true));
    await act(async () => {
      view = render(
        <ApiClientProvider client={client}>
          <ClientStateProvider state={state}>{record.within(<Content />)}</ClientStateProvider>
        </ApiClientProvider>,
      );
    });
  };
  const reopen = async (): Promise<void> => {
    await act(async () => {
      view?.unmount();
      state.presentation.setSummaryOpen(false);
    });
    await open();
  };
  await open();
  await screen.findByLabelText('Sentence 1');
  return { record, reads, signals, reopen, sent: () => sent };
}

const sentence = () => screen.queryByLabelText('Sentence 1') as HTMLTextAreaElement | null;
const line = () => screen.queryByText(UNCHECKED_LINE, { selector: '.held-notice p, .summary-outcome p' });

describe('what one check of a restricted person reads at most', () => {
  it.each([
    ['300 relationships', stored(300), 300],
    ['100 derived relationships', derived(100), 100],
    ['100 aggregate and derived relationships together', [...aggregates(50), ...derived(50)], 100],
  ])('is read and drawn again with %s', async (_name, refs, expected) => {
    const h = await drafted(refs);
    await h.reopen();
    await screen.findByLabelText('Sentence 1');
    expect(h.reads.calls.reduce((total, call) => total + call.edges.length + call.aggregates.length + call.derived.length, 0)).toBe(expected);
    expect(line()).toBeNull();
  });

  it.each([
    ['301 relationships', stored(301)],
    ['101 derived relationships', derived(101)],
    ['101 aggregate and derived relationships together', [...aggregates(50), ...derived(51)]],
  ])('is not read at all with %s, and nothing of it is drawn', async (_name, refs) => {
    const h = await drafted(refs);
    await h.reopen();
    expect(h.reads.calls).toEqual([]);
    expect(sentence()).toBeNull();
    expect(line()).toBeTruthy();
  });
});

describe('a check that passes its deadline', () => {
  it('ends with the line, keeps neither the draft nor what was typed in it, and does not ask again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const h = await drafted([EDGE.ref]);
    fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'My own wording.' } });
    const release = h.reads.hold();
    await h.reopen();
    expect(h.reads.calls).toHaveLength(1);
    await act(async () => void (await vi.advanceTimersByTimeAsync(AGGREGATE_REFS_WAIT_MS - 2000)));
    expect(line()).toBeNull();
    expect(sentence()).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(line()).toBeTruthy();
    expect(sentence()).toBeNull();
    expect(h.signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(screen.queryByRole('button', { name: HELD_TRY_AGAIN })).toBeNull();
    // an answer that comes late, and a later look, bring nothing back
    await act(async () => release());
    await h.reopen();
    expect(sentence()).toBeNull();
    expect(screen.queryByDisplayValue('My own wording.')).toBeNull();
    expect(h.reads.calls).toHaveLength(1);
    expect(h.sent()).toBe(1);
  });
});
