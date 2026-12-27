import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { SummaryResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { edge, key, node, ref } from '../state/test-data.js';
import { createAssistantSession, registerAssistantSession } from '../assistant/assistant-session.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { bindSummaryPanel } from '../summary/summary-binder.js';
import { createPanelRegistry, type PanelEntry } from '../workspace/panel-registry.js';
import { SUMMARY_COPY } from '../summary/copy.js';
import { CLEARED_LINE, LEFT_OUT_LINE, UNCHECKED_LINE } from './copy.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';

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

function harness({ restricted = false, draft = DRAFT }: { readonly restricted?: boolean; readonly draft?: SummaryResponse | (() => SummaryResponse | Promise<SummaryResponse>) } = {}) {
  const state = createClientState();
  state.bindSource('a');
  const result = { sourceId: 'a', nodes: [node('a', 'ent-1'), node('a', 'ent-2')], edges: [EDGE] };
  const record = { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' as const } };
  state.show({ id: 'inv-1', sourceId: 'a', record, resultKeys: [key('a')], nodeRefs: [ref('a', 'type-a', 'ent-1'), ref('a', 'type-a', 'ent-2')], edgeRefs: [EDGE.ref] }, [{ key: key('a'), result }]);
  const held = heldRecord(state, { restricted });
  const reads = refReads();
  const panels = createPanelRegistry();
  let registered: PanelEntry | undefined;
  unbind.push(bindSummaryPanel(state, { ...panels, register: (panel) => ((registered = panel), () => (registered = undefined)) }));
  let sent = 0;
  let copies = 0;
  let tags: typeof TAGS | undefined = TAGS;
  const client = fakeClient({
    summarize: async () => {
      sent += 1;
      const answer = await (typeof draft === 'function' ? draft() : draft);
      return { ok: true, value: under(answer, tags) };
    },
    readRefs: reads.readRefs,
    copyToNotes: async () => {
      copies += 1;
      return { ok: true, value: { copied: 1, notCopied: 0, alreadyCopied: false, version: 2, save: { state: 'unsaved', savedAt: null } } };
    },
  });
  draftSyncOf(state, client).adopt('inv-1', { version: 1, notes: null, basedOnViewId: null, writable: true });
  const assistant = createAssistantSession();
  unbind.push(registerAssistantSession(state, assistant));
  const Content = () => {
    const Panel = registered?.content;
    return Panel === undefined ? null : <Panel />;
  };
  let view: ReturnType<typeof render> | undefined;
  return {
    record: held,
    reads,
    sent: () => sent,
    copies: () => copies,
    attached: () => assistant.store.getState().summary,
    answerUnder: (next: typeof TAGS | undefined) => (tags = next),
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

const storable = { ...DRAFT, sentences: [{ text: 'ent-1 and ent-2 are linked.', cites: ['e1'], storable: true }] } as unknown as SummaryResponse;

describe('using a drafted summary after access changed without the page knowing', () => {
  const stale = async () => {
    const h = harness({ draft: storable });
    await h.open();
    await draftIt();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    return h;
  };

  it('reads the record before Copy to notes and sends nothing', async () => {
    const h = await stale();
    await act(async () => void (await userEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.copyToNotes }))));
    expect(h.copies()).toBe(0);
    expect(sentence()).toBeNull();
    expect(note(CLEARED_LINE)).toBeTruthy();
  });

  it('reads the record before Ask about it and attaches nothing', async () => {
    const h = await stale();
    await act(async () => void (await userEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.askAbout }))));
    expect(h.attached()).toBeUndefined();
    expect(sentence()).toBeNull();
    expect(note(CLEARED_LINE)).toBeTruthy();
  });

  it('sends nothing while the record cannot be read, and keeps the draft', async () => {
    const h = harness({ draft: storable });
    await h.open();
    await draftIt();
    h.record.fail();
    await act(async () => void (await userEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.copyToNotes }))));
    expect(h.copies()).toBe(0);
    expect(sentence()).toBeNull();
    expect(note(UNCHECKED_LINE)).toBeTruthy();
    h.record.restore();
    await act(async () => void (await userEvent.click(screen.getByRole('button', { name: 'Try again' }))));
    expect(sentence()?.value).toBe('ent-1 and ent-2 are linked.');
  });

  async function pressAndWait(label: string) {
    const h = harness({ draft: storable });
    await h.open();
    await draftIt();
    const release = h.record.hold();
    await userEvent.click(screen.getByRole('button', { name: label }));
    return { ...h, arrive: () => act(async () => release()) };
  }

  it('sends what was pressed once the record has been read', async () => {
    const h = await pressAndWait(SUMMARY_COPY.copyToNotes);
    expect(h.copies()).toBe(0);
    await h.arrive();
    expect(h.copies()).toBe(1);
  });

  it.each([
    ['edited', () => void fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'My own wording.' } })],
    ['discarded', () => void fireEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.discard }))],
  ])('sends nothing to the notes where the draft is %s while the record is read', async (_name, leave) => {
    const h = await pressAndWait(SUMMARY_COPY.copyToNotes);
    await act(async () => leave());
    await h.arrive();
    expect(h.copies()).toBe(0);
  });

  it('attaches nothing where the draft is discarded while the record is read', async () => {
    const h = await pressAndWait(SUMMARY_COPY.askAbout);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.discard })));
    await h.arrive();
    expect(h.attached()).toBeUndefined();
  });

  it('copies when the record allows the same', async () => {
    const h = harness({ draft: storable });
    await h.open();
    await draftIt();
    await act(async () => void (await userEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.copyToNotes }))));
    expect(h.copies()).toBe(1);
  });
});

describe('a drafted summary held on the page when access changes', () => {
  it('goes with its edits when the source allows something else now, and nothing is drafted again', async () => {
    const h = await openWithDraft();
    await h.record.change(OTHER_ALLOWANCE);
    expect(sentence()).toBeNull();
    expect(screen.queryByDisplayValue('My own wording.')).toBeNull();
    expect(note(CLEARED_LINE)).toBeTruthy();
    await h.record.change(TAGS);
    expect(sentence()).toBeNull();
    expect(h.sent()).toBe(1);
  });

  it('moves the focus to the line that says so when what was cleared held it', async () => {
    const h = await openWithDraft();
    act(() => (sentence() as HTMLTextAreaElement).focus());
    await h.record.change(OTHER_ALLOWANCE);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain(CLEARED_LINE);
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
    await screen.findByText(CLEARED_LINE);
    expect(sentence()).toBeNull();
    expect(h.record.reads()).toBeGreaterThan(before);
    expect(h.sent()).toBe(1);
  });
});

const LONG = {
  ...DRAFT,
  sentences: [
    { text: 'ent-1 and ent-2 are linked.', cites: ['e1'], storable: true },
    { text: 'They share three transfers.', cites: ['e1'], storable: false },
    { text: 'The activity is unusual.', cites: [], storable: false },
    { text: 'The link is stored.', cites: ['e1'], storable: true },
  ],
  status: 'partial',
  removedCount: 2,
} as unknown as SummaryResponse;

describe('a draft asked for again while one the person edited is on the page', () => {
  const regenerate = async (meanwhile: (h: Awaited<ReturnType<typeof openWithDraft>>) => void | Promise<void>) => {
    let release = (): void => undefined;
    let first = true;
    const h = harness({
      draft: () => {
        if (first) return ((first = false), DRAFT);
        return new Promise<SummaryResponse>((resolve) => (release = () => resolve(DRAFT)));
      },
    });
    await h.open();
    await draftIt();
    fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'My own wording.' } });
    await userEvent.click(screen.getByRole('button', { name: SUMMARY_COPY.regenerate }));
    await meanwhile(h);
    await act(async () => release());
    return h;
  };

  it('keeps what was typed where the new one arrives while the record cannot be read', async () => {
    const h = await regenerate(async (h) => {
      h.record.fail();
      await h.record.readAgain();
    });
    h.record.restore();
    await h.record.readAgain();
    expect(sentence()?.value).toBe('My own wording.');
  });

  it('keeps what was typed where the new one says nothing of the access it was made under', async () => {
    await regenerate((h) => void h.answerUnder(undefined));
    expect(sentence()?.value).toBe('My own wording.');
    expect(screen.getByText(UNCHECKED_LINE, { selector: '.summary-outcome p' })).toBeTruthy();
  });
});

describe('a drafted summary shown again to a person for whom a type is restricted', () => {
  const restrictedDraft = async (draft = LONG) => {
    const h = harness({ restricted: true, draft });
    await h.open();
    await draftIt();
    return h;
  };
  const reopen = async (h: Awaited<ReturnType<typeof restrictedDraft>>) => {
    await h.close();
    await h.open();
  };
  const texts = () => [...document.querySelectorAll<HTMLTextAreaElement>('.summary-sentence')].map((field) => field.value);

  it('is read by reference first, leaves out each sentence that cannot be checked and draws no figure', async () => {
    const h = await restrictedDraft();
    expect(texts()).toHaveLength(4);
    expect(h.reads.calls).toEqual([]);
    await reopen(h);
    expect(h.reads.calls).toHaveLength(1);
    expect(texts()).toEqual(['ent-1 and ent-2 are linked.', 'The link is stored.']);
    expect(screen.getByText(LEFT_OUT_LINE)).toBeTruthy();
    expect(document.querySelector('.summary-coverage')).toBeNull();
    expect(document.querySelector('.summary-sent')).toBeNull();
    expect(screen.queryByText(/removed/i, { selector: 'p.summary-note' })).toBeNull();
    expect(document.querySelector('.summary-panel [role="status"]')?.textContent).toBe(SUMMARY_COPY.drafted);
  });

  const action = (name: string) => screen.getByRole('button', { name }).hasAttribute('disabled');

  it('offers neither a copy nor a question about it where a sentence is left out, as either would send the whole draft', async () => {
    const h = await restrictedDraft();
    expect(action(SUMMARY_COPY.askAbout)).toBe(false);
    await reopen(h);
    expect(action(SUMMARY_COPY.copyToNotes)).toBe(true);
    expect(action(SUMMARY_COPY.askAbout)).toBe(true);
  });

  it('offers both where nothing is left out', async () => {
    const h = await restrictedDraft({ ...DRAFT, sentences: [{ text: 'ent-1 and ent-2 are linked.', cites: ['e1'], storable: true }] } as unknown as SummaryResponse);
    await reopen(h);
    expect(action(SUMMARY_COPY.copyToNotes)).toBe(false);
    expect(action(SUMMARY_COPY.askAbout)).toBe(false);
  });

  it('judges an edited sentence as it reads when it is shown again, and leaves what is typed after that', async () => {
    const h = await restrictedDraft();
    fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'They moved funds 4 times.' } });
    await reopen(h);
    expect(texts()).toEqual(['The link is stored.']);
    fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'I counted 2 of them.' } });
    expect(texts()).toEqual(['I counted 2 of them.']);
  });

  it('says nothing is left out where nothing is', async () => {
    const h = await restrictedDraft(DRAFT);
    await reopen(h);
    expect(texts()).toEqual(['ent-1 and ent-2 are linked.']);
    expect(screen.queryByText(LEFT_OUT_LINE)).toBeNull();
  });

  it('goes with its edits when something it cites no longer resolves', async () => {
    const h = await restrictedDraft();
    fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'My own wording.' } });
    await h.close();
    h.reads.removeEdges();
    await h.open();
    expect(texts()).toEqual([]);
    expect(screen.queryByDisplayValue('My own wording.')).toBeNull();
    expect(note(UNCHECKED_LINE)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(h.sent()).toBe(1);
  });
});

describe('the text sent for a draft with no support, held on the page', () => {
  const UNSUPPORTED = { status: 'unsupported', removedCount: 2, coverage: { retrieval: '2 shown', summary: 'none cited' }, sent: 'the-held-text', model: 'stub-model', calls: 3 } as unknown as SummaryResponse;
  const held = () => screen.queryByText('the-held-text');

  async function unsupported(options: { readonly restricted?: boolean } = {}) {
    const h = harness({ ...options, draft: UNSUPPORTED });
    await h.open();
    await screen.findByRole('button', { name: 'Regenerate' });
    expect(held()).not.toBeNull();
    return h;
  }

  it('goes when the source allows something else now', async () => {
    const h = await unsupported();
    await h.record.change(OTHER_ALLOWANCE);
    expect(held()).toBeNull();
    expect(note(CLEARED_LINE)).toBeTruthy();
    expect(h.sent()).toBe(1);
  });

  it('is dropped, as nothing in it can be read again, when a restricted person is shown it after a spell without a check', async () => {
    const h = await unsupported({ restricted: true });
    h.record.fail();
    await h.record.readAgain();
    expect(held()).toBeNull();
    h.record.restore();
    await h.record.readAgain();
    expect(held()).toBeNull();
    expect(note(UNCHECKED_LINE)).toBeTruthy();
    expect(h.sent()).toBe(1);
    expect(h.reads.calls).toEqual([]);
  });

});

describe('an outcome that arrives beside a held draft', () => {
  it('is not stored under the draft when it was made under other access, and the draft stays', async () => {
    const outcomes = [DRAFT, { status: 'unsupported', removedCount: 2, coverage: { retrieval: '2 shown', summary: 'none cited' }, sent: 'the-held-text', model: 'stub-model', calls: 3 } as unknown as SummaryResponse];
    let at = 0;
    let answer: () => void = () => undefined;
    const later = new Promise<void>((resolve) => (answer = resolve));
    const h = harness({ draft: () => (at++ === 0 ? (outcomes[0] as SummaryResponse) : (later.then(() => outcomes[1]) as unknown as SummaryResponse)) });
    await h.open();
    await draftIt();
    h.answerUnder(OTHER_ALLOWANCE);
    await userEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    // it arrives while the source has no tag, so it cannot be told apart from the record
    await h.record.change(undefined);
    await act(async () => answer());
    await h.record.change(TAGS);
    expect(screen.queryByText('the-held-text')).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
    expect(sentence()).not.toBeNull();
  });
});
