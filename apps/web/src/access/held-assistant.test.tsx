import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ASSISTANT_NOT_ANSWERED_SENTENCE, type AssistantThreadResponse, type AssistantTurnAnswer } from '@neburyx/contracts';
import type { TurnStep } from '../api/turn-stream.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { bindAssistantPanel } from '../assistant/assistant-binder.js';
import { AssistantPanel } from '../assistant/assistant-panel.js';
import { AssistantSessionProvider, createAssistantSession, type Turn } from '../assistant/assistant-session.js';
import { readChatAgain } from '../assistant/use-shown-again.js';
import { ASSISTANT_COPY } from '../assistant/copy.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { aiStatus, me } from '../test-utils.js';
import { installFakeBroadcastChannel } from '../windows/fake-broadcast.js';
import { createWindowChannel } from '../windows/window-channel.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { ACCESS_CHANGED_LINE, UNCHECKED_LINE } from './copy.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';
import { QUIET_MS } from '../waiting.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

const ANSWER: AssistantTurnAnswer = { status: 'not-answered', route: 'view', sentence: ASSISTANT_NOT_ANSWERED_SENTENCE };
const STORED_QUESTION = 'an earlier question';
const THREAD: AssistantThreadResponse = { turns: [{ id: 't-1', seq: 1, route: 'view', outcome: 'refused', question: STORED_QUESTION, accessChanged: true } as AssistantThreadResponse['turns'][number]], earlierTurns: 0, previousThreadClearedAt: null };
const SUMMARY = { token: 'tok', sentences: ['A held sentence of the summary.'], model: 'stub-model', arrivedAt: Date.now(), status: 'attached' as const };

type StoredTurn = AssistantThreadResponse['turns'][number];
const stored = (...turns: readonly Partial<StoredTurn>[]): AssistantThreadResponse => ({ ...THREAD, turns: turns.map((turn, at) => ({ id: `t-${at + 1}`, seq: at + 1, route: 'view', outcome: 'refused', ...turn }) as StoredTurn) });

function harness(thread: AssistantThreadResponse = THREAD, { restricted = false, sent, unread = false }: { readonly restricted?: boolean; readonly sent?: Promise<void>; readonly unread?: boolean } = {}) {
  const state = createClientState();
  state.bindSource('a');
  state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  const session = createAssistantSession(null);
  unbind.push(bindAssistantPanel(state, createPanelRegistry(), session));
  const record = heldRecord(state, { restricted, client: { getAiStatus: async () => ({ ok: true, value: aiStatus({ summary: true, assistant: 1000 }) }) } });
  let tags: typeof TAGS | undefined = TAGS;
  let reads = 0;
  let turns = 0;
  let answer: AssistantTurnAnswer = ANSWER;
  let steps: readonly TurnStep[] | undefined;
  let report: ((step: TurnStep) => void) | undefined;
  const client = fakeClient({
    assistantThread: async () => {
      reads += 1;
      if (unread) return { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
      return { ok: true, value: under(thread, tags) };
    },
    assistantTurn: async (_request, _signal, onStep) => {
      turns += 1;
      report = onStep;
      if (steps !== undefined) {
        for (const step of steps) onStep?.(step);
        return new Promise(() => undefined);
      }
      await sent;
      return { ok: true, value: under(answer, tags) };
    },
  });
  const tree = () => (
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>
        {record.within(
          <ToolsProvider registry={createToolRegistry()}>
            <AssistantSessionProvider value={session}>
              <AssistantPanel onClose={() => undefined} />
            </AssistantSessionProvider>
          </ToolsProvider>,
        )}
      </ClientStateProvider>
    </ApiClientProvider>
  );
  let view: ReturnType<typeof render> | undefined;
  return {
    record,
    session,
    state,
    reads: () => reads,
    turns: () => turns,
    answerWith: (next: AssistantTurnAnswer) => (answer = next),
    readSteps: (next: readonly TurnStep[]) => (steps = next),
    report: (step: TurnStep) => act(async () => report?.(step)),
    answerUnder: (next: typeof TAGS | undefined) => (tags = next),
    async open(): Promise<void> {
      await act(async () => {
        view = render(tree());
      });
      await screen.findByText(STORED_QUESTION);
    },
    async reopen(): Promise<void> {
      await act(async () => {
        view = render(tree());
      });
    },
    async close(): Promise<void> {
      await act(async () => view?.unmount());
    },
    async attach(): Promise<void> {
      await act(async () => session.store.setState({ ...session.store.getState(), summary: SUMMARY }));
    },
    async type(text: string): Promise<void> {
      await userEvent.type(screen.getByLabelText(ASSISTANT_COPY.fieldLabel), text);
    },
  };
}

const field = () => screen.getByLabelText(ASSISTANT_COPY.fieldLabel) as HTMLTextAreaElement;
const note = (words: string) => screen.queryByText(words, { selector: '.held-notice p' });

describe('the Assistant chat held on the page when access changes', () => {
  it('drops the attached summary with its line, reads the thread again, keeps what was not sent and sends nothing', async () => {
    const h = harness();
    await h.open();
    await h.attach();
    await h.type('not sent yet');
    expect(screen.queryByText('A held sentence of the summary.')).not.toBeNull();
    h.answerUnder(OTHER_ALLOWANCE);
    await h.record.change(OTHER_ALLOWANCE);
    expect(screen.queryByText('A held sentence of the summary.')).toBeNull();
    expect(await screen.findByText(STORED_QUESTION)).toBeTruthy();
    expect(screen.getAllByText(ACCESS_CHANGED_LINE)).toHaveLength(1);
    expect(h.reads()).toBe(2);
    expect(h.turns()).toBe(0);
    expect(field().value).toBe('not sent yet');
  });

  it('says the line of the dropped summary under a thread that ends on a turn still shown', async () => {
    const h = harness(stored({ question: STORED_QUESTION }));
    await h.open();
    await h.attach();
    h.answerUnder(OTHER_ALLOWANCE);
    await h.record.change(OTHER_ALLOWANCE);
    expect(await screen.findByText(STORED_QUESTION)).toBeTruthy();
    expect(note(ACCESS_CHANGED_LINE)).not.toBeNull();
  });

  it('keeps the press to check again of an item whose line is not said again', async () => {
    const h = harness(stored({ question: STORED_QUESTION, unchecked: true }, { unchecked: true, retry: true }));
    await h.open();
    expect(screen.getAllByText(UNCHECKED_LINE)).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('says not checked of the attached summary when the source was pointed elsewhere', async () => {
    const h = harness();
    await h.open();
    await h.attach();
    h.answerUnder(OTHER_IDENTITY);
    await h.record.change(OTHER_IDENTITY);
    expect(note(UNCHECKED_LINE)).not.toBeNull();
  });

  it('reads nothing again when the record allows the same', async () => {
    const h = harness();
    await h.open();
    await h.record.readAgain();
    expect(h.reads()).toBe(1);
  });

  it('reads the record before drawing what is held, and offers Try again while that fails', async () => {
    const h = harness();
    await h.open();
    await h.close();
    const before = h.record.reads();
    h.record.fail();
    await h.reopen();
    expect(h.record.reads()).toBeGreaterThan(before);
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
    h.record.restore();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByText(STORED_QUESTION)).not.toBeNull();
  });

  it('covers the chat while the source has no tag, on screen or shown again, until the same tag is back', async () => {
    const h = harness();
    await h.open();
    await h.record.change(undefined);
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
    await h.close();
    await h.reopen();
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
    await h.record.change(TAGS);
    expect(screen.queryByText(STORED_QUESTION)).not.toBeNull();
    expect(h.reads()).toBe(1);
  });

  it('gives no example question of an empty chat while the source has no tag', async () => {
    const h = harness({ turns: [], earlierTurns: 0, previousThreadClearedAt: null });
    await h.reopen();
    expect(await screen.findByText(ASSISTANT_COPY.forExample)).toBeTruthy();
    await h.record.change(undefined);
    expect(screen.queryByText(ASSISTANT_COPY.forExample)).toBeNull();
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect(field()).toBeTruthy();
    await h.record.change(TAGS);
    expect(screen.getByText(ASSISTANT_COPY.forExample)).toBeTruthy();
  });

  it('reads a thread first read while its source had no tag again, once it has one', async () => {
    const h = harness();
    await h.record.change(undefined);
    h.answerUnder(undefined);
    await h.reopen();
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    h.answerUnder(TAGS);
    await h.record.change(TAGS);
    expect(await screen.findByText(STORED_QUESTION)).toBeTruthy();
    expect(note(UNCHECKED_LINE)).toBeNull();
  });

  it('keeps the chat covered through Try again while the source still has no tag', async () => {
    const h = harness();
    await h.open();
    await h.record.change(undefined);
    h.answerUnder(undefined);
    await h.type('a new question{Enter}');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
  });

  it.each([
    ['ends the summary once the tag is that of the answer', OTHER_ALLOWANCE, false],
    ['keeps the summary once the tag is its own again, and reads the chat again', TAGS, true],
  ])('takes an answer made under another allowance while the source has no tag, drops nothing held then, and %s', async (_then, next, keeps) => {
    let answer: () => void = () => undefined;
    const h = harness(THREAD, { sent: new Promise<void>((resolve) => (answer = resolve)) });
    await h.open();
    await h.attach();
    h.answerUnder(OTHER_ALLOWANCE);
    await h.type('a new question{Enter}');
    await h.record.change(undefined);
    await act(async () => answer());
    expect(h.session.store.getState().summary).toBeDefined();
    expect(h.session.store.getState().turns).toHaveLength(1);
    const before = h.reads();
    h.answerUnder(next);
    await h.record.change(next);
    expect(h.session.store.getState().summary !== undefined).toBe(keeps);
    expect(h.session.store.getState().turns).toEqual([]);
    expect(h.reads()).toBeGreaterThan(before);
  });

  it.each([
    ['sends the plan back with the decision while the source allows what it did', undefined, 2],
    ['cancels on the page and sends nothing back once it allows something else', OTHER_ALLOWANCE, 1],
  ] as const)('a waiting step that is cancelled %s', async (_name, next, sends) => {
    const h = harness();
    await h.open();
    h.answerWith({ status: 'confirmation', pendingId: '0192f000-0000-7000-8000-0000000000a1', plan: 'sealed-plan', step: { tool: 'relationships-of-a-device', kind: 'template', subject: 'Widget One', count: { quality: 'lowerBound', value: 1200 }, page: 25 }, reads: [] } as never);
    await h.type('who uses it{Enter}');
    if (next !== undefined) h.record.changeQuietly(next);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: ASSISTANT_COPY.cancel }));
    });
    await waitFor(() => expect(h.turns()).toBe(sends));
    expect(screen.queryByRole('button', { name: ASSISTANT_COPY.cancel })).toBeNull();
  });

  it('says why a waiting step was not confirmed, though the change of access cleared the chat', async () => {
    const h = harness();
    await h.open();
    h.answerWith({ status: 'confirmation', pendingId: '0192f000-0000-7000-8000-0000000000a1', plan: 'sealed-plan', step: { tool: 'relationships-of-a-device', kind: 'template', subject: 'Widget One', count: { quality: 'lowerBound', value: 1200 }, page: 25 }, reads: [] });
    await h.type('who uses it{Enter}');
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Confirm/ }));
    });
    await waitFor(() => expect(screen.queryByText(ACCESS_CHANGED_LINE)).not.toBeNull());
    expect(h.turns()).toBe(1);
  });

  it('shows nothing a turn still out has read while its source has no tag', async () => {
    const h = harness();
    await h.open();
    h.readSteps([{ n: 1, phase: 'reading', tool: 'connected_things', label: 'First read' }]);
    await h.type('a new question{Enter}');
    expect(screen.queryAllByText(/First read/).length).toBeGreaterThan(0);
    await h.record.change(undefined);
    expect(screen.queryByText(/First read/)).toBeNull();
  });

  it('judges what goes with a message before it leaves: nothing is sent once the source allows something else, and the words are back', async () => {
    const h = harness();
    await h.open();
    await h.attach();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    h.answerUnder(OTHER_ALLOWANCE);
    await h.type('a new question{Enter}');
    expect(h.turns()).toBe(0);
    expect(h.session.store.getState().summary).toBeUndefined();
    expect(field().value).toBe('a new question');
    expect(screen.queryByText(ACCESS_CHANGED_LINE)).not.toBeNull();
  });

  it('sends nothing held where the record cannot be read at the press, and keeps the words and the summary', async () => {
    const h = harness();
    await h.open();
    await h.attach();
    h.record.fail();
    await h.type('a new question{Enter}');
    expect(h.turns()).toBe(0);
    expect(h.session.store.getState().turns).toEqual([]);
    expect(h.session.store.getState().summary).toBeDefined();
    expect(field().value).toBe('a new question');
    expect(note(UNCHECKED_LINE)).not.toBeNull();
  });

  it('keeps no step reported once the source allows something else, where no thread was read to drop', async () => {
    const h = harness(THREAD, { unread: true });
    h.readSteps([]);
    await h.reopen();
    await h.type('a new question{Enter}');
    await h.report({ n: 1, phase: 'reading', tool: 'connected_things', label: 'First read' });
    expect(screen.queryAllByText(/First read/).length).toBeGreaterThan(0);
    await h.record.change(OTHER_ALLOWANCE);
    await h.report({ n: 2, phase: 'reading', tool: 'connected_things', label: 'Second read' });
    expect(screen.queryByText(/(First|Second) read/)).toBeNull();
  });

  it('shows nothing the server read while the turn is out, only what is being done', async () => {
    const h = harness();
    await h.open();
    h.readSteps([]);
    await h.type('a new question{Enter}');
    await h.report({ n: 1, phase: 'reading', tool: 'connected_things', label: 'First read', subject: 'Widget One' });
    await h.report({ n: 2, phase: 'read-done', read: { tool: 'connected_things', label: 'First read', kind: 'intent', subject: 'Widget One', read: true, rows: 7, quality: 'exact', partial: false } });
    expect(screen.queryAllByText(/First read/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Widget One|7 rows/)).toBeNull();
  });

  it('says nothing of a step in a window whose chat is popped out', async () => {
    const restore = installFakeBroadcastChannel();
    const h = harness();
    await h.open();
    h.readSteps([]);
    await h.type('a new question{Enter}');
    await h.report({ n: 1, phase: 'reading', tool: 'connected_things', label: 'First read' });
    const said = () => document.querySelector('.assistant-panel > p[role="status"]')?.textContent;
    expect(said()).toContain('First read');
    const other = createWindowChannel({ principalId: me().principal.id, investigationId: 'inv-1', sourceId: 'a' });
    let closed: () => void = () => undefined;
    await act(async () => {
      closed = other.announce('assistant');
    });
    expect(said()).toBe(ASSISTANT_COPY.working);
    await act(async () => closed());
    other.close();
    restore();
  });

  it('sends no message with an attached summary that cannot be shown', async () => {
    const h = harness();
    await h.open();
    await h.attach();
    h.record.fail();
    await h.record.readAgain();
    await h.type('a new question{Enter}');
    expect(h.turns()).toBe(0);
    expect((screen.getByRole('button', { name: ASSISTANT_COPY.send }) as HTMLButtonElement).disabled).toBe(true);
    expect(h.session.store.getState().summary).toBeDefined();
  });

  it('asks the server to judge an answer taken while the source had no tag, once it has one', async () => {
    const h = harness();
    await h.open();
    await h.record.change(undefined);
    h.answerUnder(undefined);
    await h.type('a new question{Enter}');
    expect(h.session.store.getState().turns).toHaveLength(1);
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    const before = h.reads();
    h.answerUnder(TAGS);
    await h.record.change(TAGS);
    expect(h.session.store.getState().turns).toEqual([]);
    expect(h.reads()).toBe(before + 1);
  });

  it('stores nothing of an answer that names no access for a source the record tags, keeps the rest and puts the message back', async () => {
    const h = harness();
    await h.open();
    await h.attach();
    h.answerUnder(undefined);
    await h.type('a new question{Enter}');
    expect(h.session.store.getState().turns).toEqual([]);
    expect(h.session.store.getState().summary).toBeDefined();
    expect(screen.queryByText(STORED_QUESTION)).not.toBeNull();
    expect(field().value).toBe('a new question');
  });

  it('reads the record again for a popped-out chat that is shown here again', async () => {
    const restore = installFakeBroadcastChannel();
    const h = harness();
    await h.open();
    const other = createWindowChannel({ principalId: me().principal.id, investigationId: 'inv-1', sourceId: 'a' });
    let closed: () => void = () => undefined;
    await act(async () => {
      closed = other.announce('assistant');
    });
    expect(screen.queryByText(ASSISTANT_COPY.poppedOutTitle)).not.toBeNull();
    h.record.fail();
    const before = h.record.reads();
    await act(async () => closed());
    expect(h.record.reads()).toBeGreaterThan(before);
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
    other.close();
    restore();
  });

  it('gives the thread its place back once a popped-out chat that returns has had its record read', async () => {
    const restore = installFakeBroadcastChannel();
    const h = harness();
    await h.open();
    // as a browser does: a body with no turns in it holds no scrolled place
    const body = document.querySelector('.assistant-body') as HTMLElement;
    const room = (): number => (screen.queryByText(STORED_QUESTION) === null ? 0 : 800);
    let top = 0;
    Object.defineProperties(body, {
      scrollHeight: { get: () => room() + 200 },
      clientHeight: { get: () => 200 },
      scrollTop: { get: () => (top = Math.min(top, room())), set: (next: number) => void (top = Math.max(0, Math.min(next, room()))) },
    });
    await act(async () => {
      body.scrollTop = 300;
      fireEvent.scroll(body);
    });
    const other = createWindowChannel({ principalId: me().principal.id, investigationId: 'inv-1', sourceId: 'a' });
    let closed: () => void = () => undefined;
    await act(async () => {
      closed = other.announce('assistant');
    });
    const release = h.record.hold();
    await act(async () => closed());
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(body.scrollTop).toBe(0);
    await act(async () => release());
    expect(screen.queryByText(STORED_QUESTION)).not.toBeNull();
    expect(body.scrollTop).toBe(300);
    other.close();
    restore();
  });

  it('shows nothing for the first moment of a check, then the thread as loading, until the record is read', async () => {
    const h = harness();
    await h.open();
    await h.close();
    const release = h.record.hold();
    await h.reopen();
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(screen.queryByText(ASSISTANT_COPY.storedLoading)).toBeNull();
    const line = await screen.findByText(ASSISTANT_COPY.storedLoading, {}, { timeout: QUIET_MS * 3 });
    expect(line.getAttribute('role')).toBe('status');
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    await act(async () => release());
    expect(await screen.findByText(STORED_QUESTION)).toBeTruthy();
    expect(screen.queryByText(ASSISTANT_COPY.storedLoading)).toBeNull();
  });

  it('stores nothing of an answer made under another allowance than the record says, and asks nothing again', async () => {
    const h = harness();
    await h.open();
    h.answerUnder(OTHER_ALLOWANCE);
    h.record.changeQuietly(OTHER_ALLOWANCE);
    await h.type('a new question{Enter}');
    expect(screen.queryByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeNull();
    // no turn of it is shown; the message is back in the field to be sent again
    expect(screen.queryByText('a new question', { ignore: 'textarea' })).toBeNull();
    expect(field().value).toBe('a new question');
    // the server says it of each turn it kept, so the page adds no line of its own
    expect(note(ACCESS_CHANGED_LINE)).toBeNull();
    expect(await screen.findByText(STORED_QUESTION)).toBeTruthy();
    expect(h.reads()).toBeLessThanOrEqual(3);
    expect(h.turns()).toBe(1);
  });

  it('shows nothing held after a refused answer while the record cannot be read', async () => {
    const h = harness();
    await h.open();
    h.answerUnder(OTHER_ALLOWANCE);
    h.record.fail();
    await h.type('a new question{Enter}');
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(screen.queryByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeNull();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('stops trying when the thread keeps coming under other access than the record says', async () => {
    const h = harness();
    h.answerUnder(OTHER_ALLOWANCE);
    await act(async () => {
      await h.reopen();
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    expect(screen.queryByText(ASSISTANT_COPY.storedFailed, { exact: false })).not.toBeNull();
    expect(h.reads()).toBeLessThanOrEqual(3);
  });

  it('keeps what was not sent through a change of masking', async () => {
    const h = harness();
    await h.open();
    await h.type('not sent yet');
    await act(async () => h.state.setMask(true));
    expect(h.session.store.getState().input).toBe('not sent yet');
  });
});

describe('a summary attached to the chat of a person for whom a type is restricted', () => {
  const sentence = () => screen.queryByText('A held sentence of the summary.');
  async function shown(options: { readonly restricted: boolean }) {
    const h = harness(stored({ question: STORED_QUESTION }), options);
    await h.open();
    await act(async () => h.session.store.setState({ ...h.session.store.getState(), made: { sourceId: 'a', under: TAGS } }));
    await act(async () => h.session.store.setState({ ...h.session.store.getState(), summary: { ...SUMMARY, sentences: [...SUMMARY.sentences] } }));
    expect(sentence()).not.toBeNull();
    return h;
  }

  it('ends a choice that is still out, with what it holds, when the panel is opened again', async () => {
    const h = await shown({ restricted: true });
    const out = new AbortController();
    await act(async () => {
      h.session.requests.set(7, out);
      h.session.store.setState({ ...h.session.store.getState(), turns: [{ id: 7, message: 'which one', outcome: { kind: 'pending', call: 'choice', question: 'which one', candidates: [] } } as unknown as Turn] });
    });
    await h.close();
    await h.reopen();
    expect(h.session.store.getState().turns).toEqual([]);
    expect(out.signal.aborted).toBe(true);
  });

  it('is drawn as it arrived, and dropped with the line when the panel is opened again', async () => {
    const h = await shown({ restricted: true });
    await h.close();
    await h.reopen();
    expect(sentence()).toBeNull();
    expect(note(UNCHECKED_LINE)).not.toBeNull();
    expect(h.session.store.getState().summary).toBeUndefined();
    expect(screen.queryByRole('button', { name: ASSISTANT_COPY.summaryRemove })).toBeNull();
  });

  it('is not drawn while the source has no tag, and is dropped once it has one', async () => {
    const h = await shown({ restricted: true });
    await h.record.change(undefined);
    expect(sentence()).toBeNull();
    await h.close();
    await h.reopen();
    expect(sentence()).toBeNull();
    expect(h.session.store.getState().summary).toBeDefined();
    await h.record.change(TAGS);
    expect(sentence()).toBeNull();
    expect(h.session.store.getState().summary).toBeUndefined();
  });

  it('stays through a reopening where no type is restricted', async () => {
    const h = await shown({ restricted: false });
    await h.close();
    await h.reopen();
    expect(sentence()).not.toBeNull();
  });
});

describe('a message sent with an attached summary', () => {
  it('is not sent where the summary is taken off while it waits for the record: the words are back in the field', async () => {
    const h = harness();
    await h.open();
    await act(async () => h.session.store.setState({ ...h.session.store.getState(), made: { sourceId: 'a', under: TAGS }, summary: SUMMARY }));
    const release = h.record.hold();
    await h.type('what does it say{Enter}');
    await userEvent.click(screen.getByRole('button', { name: ASSISTANT_COPY.summaryRemove }));
    await act(async () => release());
    expect(h.turns()).toBe(0);
    expect(field().value).toBe('what does it say');
  });
});

describe('a send refused after the chat was read again', () => {
  it('takes back its own message and nothing the chat has since dropped', async () => {
    const h = harness(stored({ question: STORED_QUESTION }), { restricted: true });
    await h.open();
    await act(async () => h.session.store.setState({ ...h.session.store.getState(), made: { sourceId: 'a', under: TAGS }, summary: SUMMARY, turns: [{ id: 7, message: 'answered before', outcome: { kind: 'not-answered', sentence: 'nothing' } }], nextId: 8 }));
    const release = h.record.hold();
    await h.type('and then{Enter}');
    await act(async () => readChatAgain(h.session));
    h.record.fail();
    await act(async () => release());
    expect(h.session.store.getState().turns).toEqual([]);
    expect(field().value).toBe('and then');
  });
});

describe('a chat shown again to a person for whom a type is restricted', () => {
  it('is read from the server again after its source had no tag for a time', async () => {
    const h = harness(stored({ question: STORED_QUESTION }), { restricted: true });
    await h.open();
    await screen.findByText(STORED_QUESTION);
    await act(async () => h.session.store.setState({ ...h.session.store.getState(), made: { sourceId: 'a', under: TAGS } }));
    const before = h.reads();
    await h.record.change(undefined);
    expect(screen.queryByText(STORED_QUESTION)).toBeNull();
    await h.record.change(TAGS);
    await screen.findByText(STORED_QUESTION);
    expect(h.reads()).toBeGreaterThan(before);
  });

  const openTurn = (kind: string, id = 7): Turn => ({ id, message: 'how many are linked', outcome: { kind } }) as unknown as Turn;
  async function readAgainOver(turns: readonly Turn[], input: string) {
    const h = harness(stored({ question: STORED_QUESTION }), { restricted: true });
    await act(async () => h.session.store.setState({ ...h.session.store.getState(), turns, input }));
    await act(async () => readChatAgain(h.session));
    return h.session.store.getState();
  }

  it.each(['waiting', 'clarification', 'heavy'])('puts the question of a turn that stood %s back in the field, which a failed read then leaves to ask again', async (kind) => {
    const after = await readAgainOver([openTurn(kind)], '');
    expect(after.turns).toEqual([]);
    expect(after.input).toBe('how many are linked');
  });

  it.each([
    ['waiting', 'how many are linked\nand who owns it'],
    ['clarification', 'how many are linked\nand who owns it'],
    ['heavy', 'and who owns it'],
  ])('keeps what was typed since a turn stood %s, with the question above it only where the server keeps no words of it', async (kind, input) => {
    expect((await readAgainOver([openTurn(kind)], 'and who owns it')).input).toBe(input);
  });

  it('brings back the question of the choice still out, though a later turn was answered', async () => {
    const choosing = { id: 7, message: 'how many are linked', outcome: { kind: 'pending', call: 'choice', question: 'which one', candidates: [] } } as unknown as Turn;
    const after = await readAgainOver([choosing, { id: 8, message: 'something else', outcome: { kind: 'not-answered', sentence: 'nothing' } } as Turn], 'and who owns it');
    expect(after.input).toBe('how many are linked\nand who owns it');
  });

  it('brings back the last question over a Continue still out further up, whose words the server keeps', async () => {
    const continuing = { id: 7, message: 'how many are linked', outcome: { kind: 'pending', call: 'continue' } } as unknown as Turn;
    const after = await readAgainOver([continuing, { id: 8, message: 'who owns it', outcome: { kind: 'clarification' } } as unknown as Turn], '');
    expect(after.input).toBe('who owns it');
  });

  it('brings back no question the person has moved on from', async () => {
    const after = await readAgainOver([openTurn('clarification'), { id: 8, message: 'something else', outcome: { kind: 'not-answered', sentence: 'nothing' } } as Turn], '');
    expect(after.turns).toEqual([]);
    expect(after.input).toBe('');
  });

  async function reopened(restricted: boolean) {
    const h = harness(stored({ question: STORED_QUESTION }), { restricted });
    await h.open();
    await h.close();
    const before = h.reads();
    await h.reopen();
    await screen.findByText(STORED_QUESTION);
    return h.reads() - before;
  }

  it('is read from the server again before it is drawn', async () => {
    expect(await reopened(true)).toBe(1);
  });

  it('is read from the server again when its answer arrived while the panel was closed', async () => {
    let send: () => void = () => undefined;
    const h = harness(stored({ question: STORED_QUESTION }), { restricted: true, sent: new Promise<void>((resolve) => (send = resolve)) });
    await h.open();
    await h.type('a question still out{Enter}');
    await h.close();
    await act(async () => send());
    const before = h.reads();
    await h.reopen();
    await screen.findByText(STORED_QUESTION);
    expect(h.reads() - before).toBe(1);
    expect(screen.queryByText(ASSISTANT_NOT_ANSWERED_SENTENCE)).toBeNull();
  });

  it('is drawn from what was read where no type is restricted', async () => {
    expect(await reopened(false)).toBe(0);
  });
});
