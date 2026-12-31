// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ASK_REFUSAL_SENTENCES } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient, ApiResult } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { AskPanel } from '../ask/ask-panel.js';
import { AskSessionProvider, createAskSession } from '../ask/ask-session.js';
import { harness, RECORD, REFUSE, typeAndSend } from '../assistant/assistant-kit.js';
import { ASSISTANT_COPY } from '../assistant/copy.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { SummaryPanel } from '../summary/summary-panel.js';
import { createSummarySession, SummarySessionProvider } from '../summary/summary-session.js';
import { aiStatus, me } from '../test-utils.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { createShellData, ShellDataProvider } from './shell-data.js';

afterEach(cleanup);

/** A call that stays out until the test answers it. */
function held<T>() {
  let answer: (value: T) => void = () => undefined;
  const signals: AbortSignal[] = [];
  const pending = new Promise<T>((resolve) => (answer = resolve));
  return { signals, call: (signal: AbortSignal | undefined) => (signals.push(signal as AbortSignal), pending), answer: (value: T) => answer(value) };
}

/** The shell's own reads over a status an administrator can change. */
function shellWith() {
  let off = false;
  const shell = createShellData(fakeClient({
    getAiStatus: async () => ({ ok: true, value: aiStatus(off ? {} : { ask: true, summary: true }) }),
    getMe: async () => ({ ok: true, value: me({}) }),
    getSources: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
  }));
  return { shell, switchOff: () => act(async () => ((off = true), shell.getState().rereadAi())) };
}

function panel(client: ApiClient, state: ClientState, children: ReactNode) {
  const { shell, switchOff } = shellWith();
  render(
    <ApiClientProvider client={client}>
      <ClientStateProvider state={state}>
        <ShellDataProvider store={shell}>
          <ToolsProvider registry={createToolRegistry()}>{children}</ToolsProvider>
        </ShellDataProvider>
      </ClientStateProvider>
    </ApiClientProvider>,
  );
  return { switchOff, ready: () => waitFor(() => expect(shell.getState().aiStatus.phase).toBe('ready')) };
}

const unread: ApiResult<never> = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };

describe('a request that is out when its feature is switched off', () => {
  it('Ask gives up the question, shows that it is unavailable and keeps the typed words', async () => {
    const out = held<ApiResult<never>>();
    const state = createClientState();
    state.bindSource('a');
    const session = createAskSession();
    const open = panel(fakeClient({ ask: async (_request, signal) => out.call(signal) }), state, <AskSessionProvider value={session}><AskPanel onClose={() => undefined} /></AskSessionProvider>);
    await open.ready();
    await userEvent.type(screen.getByLabelText('Your question'), 'who shares a device?{Enter}');
    await open.switchOff();
    expect(await screen.findByText(ASK_REFUSAL_SENTENCES.unavailable)).toBeTruthy();
    expect(out.signals[0]?.aborted).toBe(true);
    await act(async () => out.answer(unread));
    expect(screen.getByText(ASK_REFUSAL_SENTENCES.unavailable)).toBeTruthy();
    expect(session.getState().question).toBe('who shares a device?');
  });

  it('the summary gives up the draft that is being made', async () => {
    const out = held<ApiResult<never>>();
    const state = createClientState();
    state.bindSource('a');
    state.show({ id: 'inv-1', sourceId: 'a', record: RECORD, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    const session = createSummarySession();
    const open = panel(fakeClient({ summarize: async (_request, _key, signal) => out.call(signal) }), state, <SummarySessionProvider value={session}><SummaryPanel onClose={() => undefined} returnToGraph={() => undefined} /></SummarySessionProvider>);
    await waitFor(() => expect(out.signals).toHaveLength(1));
    await open.ready();
    await open.switchOff();
    expect(await screen.findByText('The case summary is not available right now.')).toBeTruthy();
    expect(out.signals[0]?.aborted).toBe(true);
  });

  it('the assistant gives up the turn and puts the message back in the field', async () => {
    const out = held<ReturnType<typeof ok>>();
    let off = false;
    const signals: AbortSignal[] = [];
    const h = harness(async (_request, signal) => (signals.push(signal as AbortSignal), out.call(signal)), 1000, undefined, false, undefined, undefined, { switchedOff: () => off });
    render(h.tree());
    await typeAndSend('hello');
    await waitFor(() => expect(signals).toHaveLength(1));
    off = true;
    await act(async () => h.shell.getState().rereadAi());
    await waitFor(() => expect(signals[0]?.aborted).toBe(true));
    await act(async () => out.answer(ok()));
    expect(screen.queryByText(REFUSE.status === 'answered' && REFUSE.route === 'refuse' ? REFUSE.sentence : '')).toBeNull();
    expect(h.session.store.getState().input).toBe('hello');
    expect(screen.queryByText(ASSISTANT_COPY.tryAgain)).toBeNull();
  });
});

const ok = () => ({ ok: true as const, value: REFUSE });
