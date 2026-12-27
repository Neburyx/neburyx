import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { AssistantSessionProvider, createAssistantSession } from '../assistant/assistant-session.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { mayReturn, useChatCopy, useChatUse } from './chat-held.js';
import { heldRecord, OTHER_ALLOWANCE, TAGS } from './held-kit.js';

const written = vi.fn(async (_text: string) => undefined);

afterEach(() => {
  cleanup();
  written.mockClear();
  vi.unstubAllGlobals();
});

async function chat() {
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: written } });
  const state = createClientState();
  state.bindSource('a');
  const record = heldRecord(state);
  await record.readAgain();
  const session = createAssistantSession(null);
  session.store.setState({ ...session.store.getState(), made: { sourceId: 'a', under: TAGS } });
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <ApiClientProvider client={fakeClient({})}>
      <ClientStateProvider state={state}>
        <AssistantSessionProvider value={session}>{record.within(children)}</AssistantSessionProvider>
      </ClientStateProvider>
    </ApiClientProvider>
  );
  const { result } = renderHook(() => ({ use: useChatUse(), copy: useChatCopy() }), { wrapper });
  const press = async (meanwhile?: () => void) => {
    const used = vi.fn();
    const refused = vi.fn();
    let copied = true;
    await act(async () => {
      result.current.use({}, used, refused);
      const copying = result.current.copy({}, 'a table').catch(() => (copied = false));
      meanwhile?.();
      await copying;
    });
    return { used: used.mock.calls.length, refused: refused.mock.calls.length, copied };
  };
  const returns = async (meanwhile?: () => void) => {
    let may: string | undefined;
    await act(async () => {
      const judging = mayReturn(state, fakeClient({}), session);
      meanwhile?.();
      may = await judging;
    });
    return may;
  };
  return { record, press, returns, session, notice: () => session.store.getState().notice };
}

describe('using what the chat holds', () => {
  it('uses and copies while the record says what it was made under', async () => {
    const h = await chat();
    expect(await h.press()).toEqual({ used: 1, refused: 0, copied: true });
    expect(written).toHaveBeenCalledWith('a table');
  });

  it('does neither once the source allows something else, which the page had not read yet', async () => {
    const h = await chat();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    expect(await h.press()).toEqual({ used: 0, refused: 1, copied: false });
    expect(written).not.toHaveBeenCalled();
    expect(h.notice()).toEqual({ kind: 'access-changed', why: 'changed' });
  });

  it('says why where the change of access cleared the chat before the press was judged', async () => {
    const h = await chat();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    const release = h.record.hold();
    setTimeout(release, 10);
    expect(await h.press(() => h.session.clear({}))).toEqual({ used: 0, refused: 1, copied: false });
    expect(h.notice()).toEqual({ kind: 'access-changed', why: 'changed' });
  });

  it('does neither while the record cannot be read', async () => {
    const h = await chat();
    h.record.fail();
    expect(await h.press()).toEqual({ used: 0, refused: 1, copied: false });
    expect(written).not.toHaveBeenCalled();
  });
});

describe('sending back what the chat holds', () => {
  it('sends it while the record says what it was made under', async () => {
    const h = await chat();
    expect(await h.returns()).toBe('yes');
  });

  it('sends nothing once the source allows something else, and says why also where that cleared the chat', async () => {
    const h = await chat();
    h.record.changeQuietly(OTHER_ALLOWANCE);
    const release = h.record.hold();
    setTimeout(release, 10);
    expect(await h.returns(() => h.session.clear({}))).toBe('no');
    expect(h.notice()).toEqual({ kind: 'access-changed', why: 'changed' });
  });

  it('sends nothing while the record cannot be read', async () => {
    const h = await chat();
    h.record.fail();
    expect(await h.returns()).toBe('no');
  });
});
