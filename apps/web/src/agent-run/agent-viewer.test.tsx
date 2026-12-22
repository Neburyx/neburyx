import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { bindAgentRun } from './agent-binder.js';
import { manualTimers } from './agent-test-kit.js';

afterEach(cleanup);

describe('an agent panel left open for a person whose role may not use AI features', () => {
  it('is closed, and nothing of it is mounted or read, its saved list included', async () => {
    const state = createClientState();
    const panels = createPanelRegistry();
    const getSavedCheckedList = vi.fn();
    const getAgentPlan = vi.fn();
    const client = { ...clientWith({ me: me({ capabilities: ['explore'] }), sources: [], aiStatus: { ...aiStatus({}), agent: { available: true } } }), getSavedCheckedList, getAgentPlan };
    const { unbind } = bindAgentRun(state, panels, createSlotRegistry(), client, { storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, timers: manualTimers(), newKey: () => 'k' });
    state.presentation.setAgentOpen(true);
    const Content = panels.view.getState()[0]?.content;
    if (Content === undefined) throw new Error('no panel was registered');
    const shell = createShellData(client);
    const view = render(
      <ClientStateProvider state={state}>
        <ShellDataProvider store={shell}>
          <Content />
        </ShellDataProvider>
      </ClientStateProvider>,
    );
    await act(async () => undefined);
    expect(view.container.textContent).toBe('');
    expect(state.presentation.view.getState().agentOpen).toBe(false);
    expect(panels.view.getState()).toEqual([]);
    expect(getSavedCheckedList).not.toHaveBeenCalled();
    expect(getAgentPlan).not.toHaveBeenCalled();
    unbind();
  });
});
