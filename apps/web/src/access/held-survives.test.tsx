import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AskAnswer, SummaryResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { bindAskPanel } from '../ask/ask-binder.js';
import { ASK_COPY } from '../ask/copy.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { openById } from '../investigations/open-flow.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf } from '../investigations/test-data.js';
import { okRun } from '../patterns/patterns-kit.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { bindSummaryPanel } from '../summary/summary-binder.js';
import { createPanelRegistry, type PanelEntry } from '../workspace/panel-registry.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { CLEARED_LINE, HELD_TRY_AGAIN, UNCHECKED_LINE } from './copy.js';
import { ACCESS, heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

const START = { investigation: investigationOf(INVESTIGATION_A, 'a', 'type-a', 'ent-1'), node: nodeOf('a', 'type-a', 'ent-1') };
const DRAFT = {
  status: 'ok',
  sentences: [{ text: 'ent-1 is in the view.', cites: ['e1'] }],
  citations: [{ key: 'e1', kind: 'entity', ref: START.node.ref }],
  coverage: { retrieval: '1 shown', summary: 'The draft cites 1 of the 1 shown elements' },
  removedCount: 0,
  sent: 'n1 type-a ent-1',
  model: 'stub-model',
  calls: 1,
  summaryToken: 'tok',
} as unknown as SummaryResponse;
const ANSWER: AskAnswer = { answered: { intent: 'shared-devices', entities: { account: 'acc-1' }, outcome: 'complete', result: { templateId: 'shared-attribute', result: okRun(['acc-2']) } } };

/** A signed-in person with an investigation open, both panels bound, and a server whose whole access version and reads a test moves. */
async function harness() {
  const state = createClientState();
  const record = heldRecord(state, { accessed: true, second: 'b' });
  const registry = () => {
    const panels = createPanelRegistry();
    const held: { content?: PanelEntry['content'] | undefined } = {};
    return { held, panels: { ...panels, register: (panel: PanelEntry) => ((held.content = panel.content), () => (held.content = undefined)) } };
  };
  const summary = registry();
  const ask = registry();
  unbind.push(bindSummaryPanel(state, summary.panels), bindAskPanel(state, ask.panels));
  let access = ACCESS;
  let drafts = 0;
  let asked = 0;
  let waiting: Promise<void> | undefined;
  const { client: base, calls } = knowing([START]);
  const client: ApiClient = {
    ...base,
    getInvestigation: async (id, signal) => {
      await waiting;
      const read = await base.getInvestigation(id, signal);
      return read.ok ? { ok: true, value: { ...read.value, access, reusable: true } } : read;
    },
    getEntity: async (ref, options, signal) => ({ ...(await base.getEntity(ref, options, signal)), access }),
    summarize: async () => {
      drafts += 1;
      return { ok: true, value: under(DRAFT, TAGS) };
    },
    ask: async () => {
      asked += 1;
      return { ok: true, value: under(ANSWER, TAGS) };
    },
  };
  const read = () => openById(client, state, INVESTIGATION_A, { principalId: 'principal-1', signedIn: true });
  const open = async () => {
    await act(async () => void (await read()));
  };
  await act(async () => record.shell.getState().reloadMe());
  await open();
  const Contents = () => {
    const Summary = summary.held.content;
    const Ask = ask.held.content;
    return (
      <>
        {Summary === undefined ? null : <Summary />}
        {Ask === undefined ? null : <Ask />}
      </>
    );
  };
  let view: ReturnType<typeof render> | undefined;
  const show = async (panel: 'summary' | 'ask') => {
    await act(async () => (panel === 'summary' ? state.presentation.setSummaryOpen(true) : state.presentation.setAskOpen(true)));
    await act(async () => {
      view = render(
        <ApiClientProvider client={client}>
          <ClientStateProvider state={state}>
            <ToolsProvider registry={createToolRegistry()}>{record.within(<Contents />)}</ToolsProvider>
          </ClientStateProvider>
        </ApiClientProvider>,
      );
    });
  };
  const hide = async () => {
    await act(async () => {
      view?.unmount();
      state.presentation.setSummaryOpen(false);
      state.presentation.setAskOpen(false);
    });
  };
  return {
    state,
    record,
    calls,
    read,
    open,
    show,
    hide,
    drafts: () => drafts,
    asked: () => asked,
    /** Gives the sources another whole access version, as a grant on another source does, with their own tags as they were. */
    async grantElsewhere(): Promise<void> {
      access = 'y'.repeat(43);
      record.moveAccess(access);
      await record.changeSecond(OTHER_ALLOWANCE);
    },
    /** The same, not yet read by the page. */
    grantElsewhereUnread(): void {
      access = 'y'.repeat(43);
      record.moveAccess(access);
    },
    holdRead(): () => void {
      let release = (): void => undefined;
      waiting = new Promise((resolve) => (release = resolve));
      return () => release();
    },
  };
}

const sentence = () => screen.queryByLabelText('Sentence 1') as HTMLTextAreaElement | null;
const question = () => screen.getByLabelText('Your question') as HTMLTextAreaElement;
const answered = () => screen.queryByText('Values taken from your question');
const line = (words: string) => screen.queryByText(words, { selector: '.held-notice p, .summary-outcome p' });

async function withEdit(h: Awaited<ReturnType<typeof harness>>): Promise<void> {
  await h.show('summary');
  await screen.findByLabelText('Sentence 1');
  fireEvent.change(sentence() as HTMLTextAreaElement, { target: { value: 'My own wording.' } });
}

async function withUnsent(h: Awaited<ReturnType<typeof harness>>): Promise<void> {
  await h.show('ask');
  await userEvent.type(question(), 'who shares a card?');
  await h.hide();
}

describe('what a person typed, after a grant on another source', () => {
  it('keeps the edited draft and the unsent question when the investigation shown is read anew', async () => {
    const h = await harness();
    await withUnsent(h);
    await withEdit(h);
    await h.grantElsewhere();
    expect(sentence()?.value).toBe('My own wording.');
    await h.open();
    // what was held under the earlier version was dropped, and the investigation read again under the new one
    expect(h.calls.getInvestigation).toHaveLength(2);
    expect(h.state.accessOf(INVESTIGATION_A)).toBe('y'.repeat(43));
    expect(sentence()?.value).toBe('My own wording.');
    await h.hide();
    await h.show('summary');
    expect(sentence()?.value).toBe('My own wording.');
    await h.hide();
    await h.show('ask');
    expect(question().value).toBe('who shares a card?');
    expect(h.drafts()).toBe(1);
    expect(h.asked()).toBe(0);
  });

  it('keeps the edited draft when the investigation is opened again before the page has read the record', async () => {
    const h = await harness();
    await withEdit(h);
    h.grantElsewhereUnread();
    const release = h.holdRead();
    let opening: ReturnType<typeof h.read> | undefined;
    await act(async () => void (opening = h.read()));
    expect(sentence()).toBeNull();
    await act(async () => {
      release();
      await opening;
    });
    await h.record.readAgain();
    expect(h.state.accessOf(INVESTIGATION_A)).toBe('y'.repeat(43));
    expect(sentence()?.value).toBe('My own wording.');
    expect(h.drafts()).toBe(1);
  });
});

describe('a question typed and not sent', () => {
  it('stays in the field through every change of access, whether or not the change clears the answer under it', async () => {
    const h = await harness();
    await h.show('ask');
    const changes = [() => h.record.change(OTHER_ALLOWANCE), () => h.record.change(OTHER_IDENTITY), () => h.grantElsewhere(), () => h.record.change(undefined)];
    for (const [index, change] of changes.entries()) {
      await h.record.change(TAGS);
      await userEvent.clear(question());
      await userEvent.type(question(), 'who shares a device?{Enter}');
      expect(answered()).not.toBeNull();
      await userEvent.clear(question());
      await userEvent.type(question(), 'and which cards?');
      await change();
      // the source's own two tags clear the answer; a grant on another source keeps it
      if (index < 2) expect(answered()).toBeNull();
      if (index === 2) expect(answered()).not.toBeNull();
      expect(question().value).toBe('and which cards?');
    }
    expect(h.asked()).toBe(4);
  });

  it.each(['open', 'closed'])('stays in the field when masking is switched with the panel %s, which clears the answer', async (panel) => {
    const h = await harness();
    await h.show('ask');
    await userEvent.type(question(), 'who shares a device?{Enter}');
    await userEvent.clear(question());
    await userEvent.type(question(), 'and which cards?');
    if (panel === 'closed') await h.hide();
    await act(async () => h.state.setMask(true));
    if (panel === 'closed') await h.show('ask');
    expect(answered()).toBeNull();
    expect(screen.getAllByText(ASK_COPY.maskingCleared).length).toBeGreaterThan(0);
    expect(question().value).toBe('and which cards?');
    expect(h.asked()).toBe(1);
  });
});

describe('an edited draft while its source has no tag', () => {
  it('is kept and not drawn, with a line and Try again, and shown with the edit once the same tag is given', async () => {
    const h = await harness();
    await withEdit(h);
    await h.record.change(undefined);
    expect(sentence()).toBeNull();
    expect(screen.queryByDisplayValue('My own wording.')).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    expect(screen.getByRole('button', { name: HELD_TRY_AGAIN })).toBeTruthy();
    await h.hide();
    await h.show('summary');
    expect(sentence()).toBeNull();
    expect(line(UNCHECKED_LINE)).toBeTruthy();
    await h.record.change(TAGS);
    expect(sentence()?.value).toBe('My own wording.');
    expect(line(UNCHECKED_LINE)).toBeNull();
    expect(h.drafts()).toBe(1);
  });

  it('is dropped with its line when the tag given then is another', async () => {
    const h = await harness();
    await withEdit(h);
    await h.record.change(undefined);
    await h.record.change(OTHER_ALLOWANCE);
    expect(sentence()).toBeNull();
    expect(line(CLEARED_LINE)).toBeTruthy();
    await h.record.change(TAGS);
    expect(sentence()).toBeNull();
    expect(h.drafts()).toBe(1);
  });
});
