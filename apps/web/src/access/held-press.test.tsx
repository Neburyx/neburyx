import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantSessionProvider, createAssistantSession } from '../assistant/assistant-session.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { useChatUse } from './chat-held.js';
import { hold } from './gate.js';
import { heldRecord, TAGS } from './held-kit.js';
import { useRunOnScreen } from './use-run-on-screen.js';

afterEach(cleanup);

async function onScreen() {
  const state = createClientState();
  state.bindSource('a');
  const record = heldRecord(state);
  await record.readAgain();
  const made = { sourceId: 'a', under: TAGS };
  const wrapper = ({ children }: { readonly children: ReactNode }) => <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>;
  const view = renderHook(({ result }) => useRunOnScreen<string, string>(state, { made: undefined, result, heavy: undefined, drop: () => undefined }), { wrapper, initialProps: { result: hold(made, 'first') } });
  await act(async () => undefined);
  const first = hold(made, 'first');
  view.rerender({ result: first });
  const press = async (...meanwhile: readonly (() => void)[]) => {
    const used = vi.fn();
    const release = record.hold();
    await act(async () => view.result.current.use(used));
    // each is drawn before the next
    for (const step of meanwhile) await act(async () => step());
    await act(async () => release());
    return used.mock.calls;
  };
  return { press, replace: () => view.rerender({ result: hold(made, 'second') }), back: () => view.rerender({ result: first }), close: () => view.unmount() };
}

describe('a press on a result, acted on once the record is read', () => {
  it('acts on the result it was made on', async () => {
    expect(await (await onScreen()).press()).toEqual([['first']]);
  });

  it('does nothing where another result has taken its place', async () => {
    const h = await onScreen();
    expect(await h.press(h.replace)).toEqual([]);
  });

  it('does nothing where the result left and came back', async () => {
    const h = await onScreen();
    expect(await h.press(h.replace, h.back)).toEqual([]);
  });

  it('does nothing where what was pressed on is no longer drawn', async () => {
    const h = await onScreen();
    expect(await h.press(h.close)).toEqual([]);
  });
});

describe('a press on what the chat holds, acted on once the record is read', () => {
  it.each([
    ['the thread stayed in sight', false, 1],
    ['the thread was put away since, though its panel stayed', true, 0],
  ])('acts where %s', async (_name, away, times) => {
    const state = createClientState();
    state.bindSource('a');
    const record = heldRecord(state);
    await record.readAgain();
    const session = createAssistantSession(null);
    session.store.setState({ ...session.store.getState(), made: { sourceId: 'a', under: TAGS } });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ClientStateProvider state={state}>{record.within(<AssistantSessionProvider value={session}>{children}</AssistantSessionProvider>)}</ClientStateProvider>
    );
    const view = renderHook(() => useChatUse(), { wrapper });
    await act(async () => undefined);
    const effect = vi.fn();
    const release = record.hold();
    await act(async () => view.result.current({}, effect));
    if (away) session.covered.times += 1;
    await act(async () => release());
    expect(effect).toHaveBeenCalledTimes(times);
  });
});
