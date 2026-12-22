import { useSyncExternalStore } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savedListPresenceOf } from '../investigations/saved-list-presence.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { createPanelRegistry, type PanelRegistry } from '../workspace/panel-registry.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { bindAgentRun } from './agent-binder.js';
import { manualTimers, settle } from './agent-test-kit.js';
import { SAVE_COPY } from './checked-list-copy.js';
import { AGENT_COPY } from './copy.js';

afterEach(cleanup);

const viewer = me({ capabilities: ['explore'], principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person', role: 'viewer' } });

function Registered({ panels }: { readonly panels: PanelRegistry }) {
  const Content = useSyncExternalStore(panels.view.subscribe, () => panels.view.getState()[0]?.content);
  return Content === undefined ? null : <Content />;
}

function workspace(getMe: ReturnType<typeof clientWith>['getMe']) {
  const state = createClientState();
  state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'Linked accounts', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  const presence = savedListPresenceOf(state);
  presence.fromRead('inv-1', true, presence.readStarted());
  const panels = createPanelRegistry();
  const slots = createSlotRegistry();
  const getSavedCheckedList = vi.fn(() => new Promise<never>(() => undefined));
  const getAgentPlan = vi.fn(() => new Promise<never>(() => undefined));
  const client = { ...clientWith({ sources: [], aiStatus: { ...aiStatus({}), agent: { available: true } } }), getMe, getSavedCheckedList, getAgentPlan };
  const { unbind } = bindAgentRun(state, panels, slots, client, { storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }, timers: manualTimers(), newKey: () => 'k' });
  const Entries = slots.view.getState().get('look-for-me');
  if (Entries === undefined) throw new Error('the header entries were not registered');
  const shell = createShellData(client);
  render(
    <ClientStateProvider state={state}>
      <ShellDataProvider store={shell}>
        <Entries />
        <Registered panels={panels} />
      </ShellDataProvider>
    </ClientStateProvider>,
  );
  return { state, panels, shell, getSavedCheckedList, getAgentPlan, unbind };
}

describe('an agent panel left open for a person who may not be shown it', () => {
  it('is closed and reads nothing more where it was on the saved list and the person may no longer use AI features', async () => {
    let person = me();
    const h = workspace(async () => ({ ok: true, value: person }));
    await act(settle);
    await userEvent.setup().click(screen.getByRole('button', { name: SAVE_COPY.entry }));
    await act(settle);
    expect(h.getSavedCheckedList).toHaveBeenCalledTimes(1);
    person = viewer;
    act(() => h.shell.getState().reload());
    await act(settle);
    expect(h.state.presentation.view.getState().agentOpen).toBe(false);
    expect(h.panels.view.getState()).toEqual([]);
    expect(screen.queryByRole('button', { name: SAVE_COPY.entry })).toBeNull();
    expect(h.getSavedCheckedList).toHaveBeenCalledTimes(1);
    h.unbind();
  });

  it.each([
    ['the person may not use AI features', async () => ({ ok: true as const, value: viewer }), false],
    ['who the person is cannot be read', async () => ({ ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } }), true],
    ['who the person is has not answered', () => new Promise<never>(() => undefined), true],
  ])('mounts nothing and reads nothing where %s', async (_label, getMe, leftOpen) => {
    const h = workspace(getMe);
    act(() => h.state.presentation.setAgentOpen(true));
    await act(settle);
    expect(screen.queryByRole('region', { name: AGENT_COPY.title })).toBeNull();
    expect(h.state.presentation.view.getState().agentOpen).toBe(leftOpen);
    expect(h.getSavedCheckedList).not.toHaveBeenCalled();
    expect(h.getAgentPlan).not.toHaveBeenCalled();
    h.unbind();
  });
});
