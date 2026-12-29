// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AskAnswer, SummaryResponse } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient } from '../api/client.js';
import { bindAskPanel } from '../ask/ask-binder.js';
import { bindAssistantPanel } from '../assistant/assistant-binder.js';
import { ASSISTANT_COPY } from '../assistant/copy.js';
import { openById } from '../investigations/open-flow.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf } from '../investigations/test-data.js';
import { okRun } from '../patterns/patterns-kit.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { bindSummaryPanel } from '../summary/summary-binder.js';
import { aiStatus } from '../test-utils.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { ACCESS, heldRecord, TAGS, under } from './held-kit.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: nodeOf('source-a', 'kind-a', 'A-1') };
const MOVED = 'y'.repeat(43);
const ANSWER: AskAnswer = { answered: { intent: 'shared-devices', entities: { account: 'acc-1' }, outcome: 'complete', result: { templateId: 'shared-attribute', result: okRun(['acc-2']) } } };
// only what the panel draws of a draft is given, so it is asserted to the answer's type
const DRAFT = {
  status: 'ok',
  sentences: [{ text: 'A-1 is linked.', cites: ['n1'] }],
  citations: [{ key: 'n1', kind: 'entity', ref: A.node.ref }],
  coverage: { retrieval: '1 shown', summary: 'The draft cites 1 of the 1 shown elements' },
  removedCount: 0,
  sent: 'n1 kind-a A-1',
  model: 'stub-model',
  calls: 1,
  summaryToken: 'tok',
} as unknown as SummaryResponse;

/** An investigation opened by a signed-in person, with the three AI panels bound; `reopen` opens it again once it is answered under another access tag, the source allowing what it did. */
async function opened() {
  let access = ACCESS;
  const { client: base } = knowing([A]);
  const client: ApiClient = {
    ...base,
    getInvestigation: async (id, signal) => {
      const read = await base.getInvestigation(id, signal);
      return read.ok ? { ok: true, value: { ...read.value, access, reusable: true } } : read;
    },
    getEntity: async (ref, options, signal) => ({ ...(await base.getEntity(ref, options, signal)), access }),
    ask: async () => ({ ok: true, value: under(ANSWER, TAGS) }),
    summarize: async () => ({ ok: true, value: under(DRAFT, TAGS) }),
    assistantThread: async () => ({ ok: true, value: { turns: [], earlierTurns: 0, previousThreadClearedAt: null } }),
  };
  const state = createClientState();
  const status = aiStatus({ assistant: 1000, ask: true, summary: true });
  const record = heldRecord(state, { sourceId: 'source-a', accessed: true, client: { getAiStatus: async () => ({ ok: true, value: status }) } });
  await record.readAgain();
  const context = { principalId: 'principal-1', mask: false, signedIn: true };
  expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'shown' });
  const panels = createPanelRegistry();
  unbind.push(bindAskPanel(state, panels), bindSummaryPanel(state, panels), bindAssistantPanel(state, panels));
  function Panels() {
    const entries = useStoreSelector(panels.view, (held) => held);
    return entries.map(({ id, content: Content }) => <Content key={id} />);
  }
  render(
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>
        <ToolsProvider registry={createToolRegistry()}>{record.within(<Panels />)}</ToolsProvider>
      </ClientStateProvider>
    </ApiClientProvider>,
  );
  return {
    async open(show: (presentation: typeof state.presentation) => void): Promise<void> {
      await act(async () => show(state.presentation));
    },
    /** `recordFirst`: the record already names the new access when the investigation is asked for; otherwise the answer is the first to name it. */
    async reopen(recordFirst: boolean): Promise<void> {
      access = MOVED;
      record.moveAccess(MOVED);
      if (recordFirst) await record.readAgain();
      let outcome: unknown;
      await act(async () => {
        outcome = await openById(client, state, INVESTIGATION_A, context);
      });
      expect(outcome).toMatchObject({ kind: 'shown', activation: 'fresh' });
      expect(state.accessOf(INVESTIGATION_A)).toBe(MOVED);
      await record.readAgain();
    },
  };
}

const PATHS = [
  ['the record already names it', true],
  ['the answer is the first to name it', false],
] as const;

describe('an investigation opened as new because its access tag changed, the source allowing what it did', () => {
  it.each(PATHS)('keeps the Ask answer and the typed question where %s', async (_path, recordFirst) => {
    const h = await opened();
    await h.open((presentation) => presentation.setAskOpen(true));
    await userEvent.type(screen.getByLabelText('Your question'), 'who shares a device?{Enter}');
    expect(screen.getByText('Values taken from your question')).toBeTruthy();
    await userEvent.clear(screen.getByLabelText('Your question'));
    await userEvent.type(screen.getByLabelText('Your question'), 'and who shares a phone?');
    expect(screen.getByLabelText<HTMLTextAreaElement>('Your question').value).toBe('and who shares a phone?');
    await h.reopen(recordFirst);
    expect(screen.getByText('Values taken from your question')).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>('Your question').value).toBe('and who shares a phone?');
  });

  it.each(PATHS)('keeps the drafted summary with its edits where %s', async (_path, recordFirst) => {
    const h = await opened();
    await h.open((presentation) => presentation.setSummaryOpen(true));
    fireEvent.change(await screen.findByLabelText('Sentence 1'), { target: { value: 'My own wording.' } });
    expect(screen.getByLabelText<HTMLTextAreaElement>('Sentence 1').value).toBe('My own wording.');
    await h.reopen(recordFirst);
    expect((await screen.findByLabelText<HTMLTextAreaElement>('Sentence 1')).value).toBe('My own wording.');
  });

  it.each(PATHS)('keeps the message typed and not sent to the Assistant where %s', async (_path, recordFirst) => {
    const h = await opened();
    await h.open((presentation) => presentation.setAssistantOpen(true));
    const field = await screen.findByLabelText<HTMLTextAreaElement>(ASSISTANT_COPY.fieldLabel);
    await userEvent.type(field, 'not sent yet');
    expect(field.value).toBe('not sent yet');
    await h.reopen(recordFirst);
    expect((await screen.findByLabelText<HTMLTextAreaElement>(ASSISTANT_COPY.fieldLabel)).value).toBe('not sent yet');
  });
});
