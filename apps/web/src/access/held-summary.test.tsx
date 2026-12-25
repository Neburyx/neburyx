import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { SummaryResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { edge, key, node, ref } from '../state/test-data.js';
import { bindSummaryPanel } from '../summary/summary-binder.js';
import { createPanelRegistry, type PanelEntry } from '../workspace/panel-registry.js';
import { ACCESS_CHANGED_LINE, UNCHECKED_LINE } from './copy.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

const EDGE = edge('a', 'rel-1', 'ent-1', 'ent-2');
const DRAFT = {
  status: 'ok',
  sentences: [{ text: 'ent-1 and ent-2 are linked.', cites: ['e1'] }],
  citations: [{ key: 'e1', kind: 'relationship', ref: EDGE.ref }],
  coverage: { retrieval: '2 shown', summary: 'The draft cites 1 of the 3 shown elements' },
  removedCount: 0,
  sent: 'n1 type-a ent-1',
  model: 'stub-model',
  calls: 1,
  summaryToken: 'tok',
} as unknown as SummaryResponse;

function harness() {
  const state = createClientState();
  state.bindSource('a');
  const result = { sourceId: 'a', nodes: [node('a', 'ent-1'), node('a', 'ent-2')], edges: [EDGE] };
  const record = { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' as const } };
  state.show({ id: 'inv-1', sourceId: 'a', record, resultKeys: [key('a')], nodeRefs: [ref('a', 'type-a', 'ent-1'), ref('a', 'type-a', 'ent-2')], edgeRefs: [EDGE.ref] }, [{ key: key('a'), result }]);
  const held = heldRecord(state);
  const panels = createPanelRegistry();
  let registered: PanelEntry | undefined;
  unbind.push(bindSummaryPanel(state, { ...panels, register: (panel) => ((registered = panel), () => (registered = undefined)) }));
  let sent = 0;
  let tags = TAGS;
  const client = fakeClient({
    summarize: async () => {
      sent += 1;
      return { ok: true, value: under(DRAFT, tags) };
    },
  });
  const Content = () => {
    const Panel = registered?.content;
    return Panel === undefined ? null : <Panel />;
  };
  let view: ReturnType<typeof render> | undefined;
  return {
    record: held,
    sent: () => sent,
    answerUnder: (next: typeof TAGS) => (tags = next),
    async open(): Promise<void> {
      await act(async () => state.presentation.setSummaryOpen(true));
      await act(async () => {
        view = render(
          <ApiClientProvider client={client}>
            <ClientStateProvider state={state}>{held.within(<Content />)}</ClientStateProvider>
          </ApiClientProvider>,
        );
      });
    },
    async close(): Promise<void> {
      await act(async () => {
        view?.unmount();
        state.presentation.setSummaryOpen(false);
      });
    },
  };
}

const sentence = () => screen.queryByLabelText('Sentence 1') as HTMLTextAreaElement | null;
const note = (words: string) => screen.queryByText(words, { selector: '.held-notice p, .summary-outcome p' });
const draftIt = async () => {
  await screen.findByLabelText('Sentence 1');
};
const openWithDraft = async () => {
  const h = harness();
  await h.open();
  await draftIt();
  fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'My own wording.' } });
  return h;
};

describe('a drafted summary held on the page when access changes', () => {
  it('goes with its edits when the source allows something else now, and nothing is drafted again', async () => {
    const h = await openWithDraft();
    await h.record.change(OTHER_ALLOWANCE);
    expect(sentence()).toBeNull();
    expect(screen.queryByDisplayValue('My own wording.')).toBeNull();
    expect(note(ACCESS_CHANGED_LINE)).toBeTruthy();
    await h.record.change(TAGS);
    expect(sentence()).toBeNull();
    expect(h.sent()).toBe(1);
  });

  it('goes with the words for not checked when the source was pointed elsewhere', async () => {
    const h = await openWithDraft();
    await h.record.change(OTHER_IDENTITY);
    expect(sentence()).toBeNull();
    expect(note(UNCHECKED_LINE)).toBeTruthy();
  });

  it('keeps the edits when the record is read again and allows the same', async () => {
    const h = await openWithDraft();
    await h.close();
    await h.record.readAgain();
    await h.open();
    expect(sentence()?.value).toBe('My own wording.');
  });

  it('is not drawn when the panel is opened again while the record cannot be read, and returns on Try again', async () => {
    const h = await openWithDraft();
    await h.close();
    h.record.fail();
    await h.open();
    expect(sentence()).toBeNull();
    expect(note(UNCHECKED_LINE)).toBeTruthy();
    h.record.restore();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(sentence()?.value).toBe('My own wording.');
    expect(h.sent()).toBe(1);
  });

  it('stores nothing of a draft that arrives under another allowance, and reads the record again', async () => {
    const h = harness();
    h.answerUnder(OTHER_ALLOWANCE);
    const before = h.record.reads();
    await h.open();
    await screen.findByText(ACCESS_CHANGED_LINE);
    expect(sentence()).toBeNull();
    expect(h.record.reads()).toBeGreaterThan(before);
    expect(h.sent()).toBe(1);
  });
});
