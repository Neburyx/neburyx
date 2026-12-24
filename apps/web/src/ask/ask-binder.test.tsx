import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AskAnswer } from '@neburyx/contracts';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { okRun } from '../patterns/patterns-kit.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';
import { createPanelRegistryFor } from '../workspace/panel-registry.js';
import { bindAskPanel } from './ask-binder.js';

// Ask's action is registered for the whole page, so a test that fails before it stops its panel would fail every test after it
const stops: (() => void)[] = [];
const bindPanel = (...args: Parameters<typeof bindAskPanel>): (() => void) => {
  const stop = bindAskPanel(...args);
  stops.push(stop);
  return stop;
};
afterEach(() => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
});

const ANSWER: AskAnswer = { answered: { intent: 'shared-devices', entities: { account: 'acc-1' }, outcome: 'complete', result: { templateId: 'shared-attribute', result: okRun(['acc-2']) } } };
const CLEARED = 'Masking changed, so this answer is cleared. Ask again to see it.';

describe('the Ask panel across a second opening by a signed-in person', () => {
  const record = { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, sourceState: 'available' as const, startingEntity: null, version: 1, save: { kind: 'unsaved' as const } };

  it('draws nothing while the server is asked, and shows the answer and the typed question again once it has answered', async () => {
    const state = createClientState();
    state.bindSource('a');
    state.show({ id: 'i-1', sourceId: 'a', record, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    const panels = createPanelRegistryFor(state);
    const register = vi.spyOn(panels, 'register');
    bindPanel(state, panels);
    const client = fakeClient({ ask: async () => ({ ok: true, value: ANSWER }) });
    act(() => state.presentation.setAskOpen(true));
    const Content = register.mock.calls.at(-1)?.[0].content as () => React.ReactNode;
    render(
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>
          <ToolsProvider registry={createToolRegistry()}>
            <Content />
          </ToolsProvider>
        </ClientStateProvider>
      </ApiClientProvider>,
    );
    await userEvent.type(screen.getByLabelText('Your question'), 'who{Enter}');
    await screen.findByRole('heading', { name: 'Answer ready' });
    act(() => state.conceal('i-1'));
    expect(screen.queryByRole('heading', { name: 'Answer ready' })).toBeNull();
    expect(screen.queryByLabelText('Your question')).toBeNull();
    act(() => void state.resume('i-1'));
    act(() => state.presentation.setAskOpen(true));
    expect(screen.getByRole('heading', { name: 'Answer ready' })).toBeTruthy();
    expect((screen.getByLabelText('Your question') as HTMLTextAreaElement).value).toBe('who');
  });
});

describe('the Ask session while its panel is closed', () => {
  it('is cleared when masking is turned on, and stays cleared when masking is turned off before the panel opens again', async () => {
    const state = createClientState();
    state.bindSource('a');
    const panels = createPanelRegistryFor(state);
    const register = vi.spyOn(panels, 'register');
    const unbind = bindPanel(state, panels);
    const client = fakeClient({ ask: async () => ({ ok: true, value: ANSWER }) });
    const view = (content: (() => React.ReactNode) | undefined) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>
          <ToolsProvider registry={createToolRegistry()}>{content?.()}</ToolsProvider>
        </ClientStateProvider>
      </ApiClientProvider>
    );
    const contentOf = () => register.mock.calls.at(-1)?.[0].content;
    act(() => state.presentation.setAskOpen(true));
    const first = render(view(() => {
      const Content = contentOf();
      return Content === undefined ? null : <Content />;
    }));
    await userEvent.type(screen.getByLabelText('Your question'), 'q{Enter}');
    await screen.findByRole('heading', { name: 'Answer ready' });
    first.unmount();
    act(() => state.presentation.setAskOpen(false));
    act(() => state.setMask(true));
    act(() => state.setMask(false));
    act(() => state.presentation.setAskOpen(true));
    render(view(() => {
      const Content = contentOf();
      return Content === undefined ? null : <Content />;
    }));
    expect(await screen.findByText(CLEARED, { selector: 'p.ask-note' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Answer ready' })).toBeNull();
    unbind();
  });

  it('holds no answer of a reveal after the source was locked while another was shown, also once the person revealed it again', async () => {
    const state = createClientState();
    const record = { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, sourceState: 'available' as const, startingEntity: null, version: 1, save: { kind: 'unsaved' as const } };
    const show = (id: string, sourceId: string) => {
      state.bindSource(sourceId);
      state.show({ id, sourceId, record, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    };
    const revealable = new Map([['a', 'revealable'], ['b', 'revealable']] as const);
    state.setMaskRules(revealable);
    show('i-1', 'a');
    state.setMask(false);
    const panels = createPanelRegistryFor(state);
    const register = vi.spyOn(panels, 'register');
    const unbind = bindPanel(state, panels);
    const client = fakeClient({ ask: async () => ({ ok: true, value: ANSWER }) });
    const open = () => {
      act(() => state.presentation.setAskOpen(true));
      const Content = register.mock.calls.at(-1)?.[0].content;
      return render(
        <ApiClientProvider client={client}>
          <ClientStateProvider state={state}>
            <ToolsProvider registry={createToolRegistry()}>{Content === undefined ? null : <Content />}</ToolsProvider>
          </ClientStateProvider>
        </ApiClientProvider>,
      );
    };
    const first = open();
    await userEvent.type(screen.getByLabelText('Your question'), 'q{Enter}');
    await screen.findByRole('heading', { name: 'Answer ready' });
    first.unmount();
    act(() => state.presentation.setAskOpen(false));

    act(() => show('i-2', 'b'));
    act(() => state.lockMask('a'));
    act(() => state.setMaskRules(revealable));
    act(() => show('i-1', 'a'));
    act(() => state.setMask(false));
    open();

    expect(await screen.findByText(CLEARED, { selector: 'p.ask-note' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Answer ready' })).toBeNull();
    unbind();
  });
});
