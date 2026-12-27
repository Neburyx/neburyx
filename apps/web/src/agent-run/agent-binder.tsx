import { heldAccessOf, tagsKeyOf } from '../access/held-access.js';
import { AiPanelGate } from '../ai/ai-panel-gate.js';
import type { ApiClient } from '../api/client.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import type { ClientState } from '../state/client-state.js';
import { createStore } from '../state/store.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import type { SlotRegistry } from '../workspace/slots.js';
import { AgentRunProvider, type AgentRunContextValue } from './agent-context.js';
import { AgentPanel } from './agent-panel.js';
import { AGENT_COPY } from './copy.js';
import { LookForMeControl } from './look-for-me-control.js';
import type { Timers } from './run-session.js';
import { createRunSessions, type KeyValueStorage } from './run-sessions.js';
import { createRunViewEntryRegistry, type RunViewEntryRegistry } from './run-view-entries.js';
import { SavedListEntry, type SavedListBinding } from './saved-list-view.js';

export const AGENT_PANEL_ID = 'agent-run';
const AGENT_PANEL_WIDTH = 380;

export interface AgentRunBindingOptions {
  readonly storage: KeyValueStorage;
  readonly timers: Timers;
  readonly newKey: () => string;
}

/** The browser's own storage, clock and timers. */
export const browserAgentRunOptions = (): AgentRunBindingOptions => ({
  storage: window.sessionStorage,
  timers: {
    now: () => performance.now(),
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(typeof handle === 'number' ? handle : undefined),
  },
  newKey: () => crypto.randomUUID(),
});

/** Lives outside React: the run outlives the panel, so its polls go on while the panel is closed. Puts the header's button in its slot and registers the panel while it is open; returns the registry where the leads and the checked list mount their bodies, and the function that takes all of it out again. */
export function bindAgentRun(
  state: ClientState,
  panels: PanelRegistry,
  slots: SlotRegistry,
  client: ApiClient,
  options: AgentRunBindingOptions,
): { readonly entries: RunViewEntryRegistry; readonly unbind: () => void } {
  const entries = createRunViewEntryRegistry();
  const access = heldAccessOf(state);
  const sourceOf = (investigationId: string): string | undefined => state.sourceOfInvestigation(investigationId) ?? undefined;
  const accessOf = (investigationId: string): string | undefined => tagsKeyOf(access.tagsOf(sourceOf(investigationId) ?? null));
  const sessions = createRunSessions({ client, storage: options.storage, timers: options.timers, newKey: options.newKey, sourceOf, accessOf });
  const unsubscribeAccess = access.record.subscribe(() => sessions.recheck());
  const saved: SavedListBinding = { view: createStore(false), client, now: () => new Date() };
  const context: AgentRunContextValue = { sessions, entries, saved };
  const close = (): void => state.presentation.setAgentOpen(false);
  const content = () => (
    <AiPanelGate close={close}>
      <AgentRunProvider value={context}>
        <AgentPanel onClose={close} />
      </AgentRunProvider>
    </AiPanelGate>
  );
  let remove: (() => void) | undefined;
  const sync = (): void => {
    const open = state.presentation.view.getState().agentOpen;
    if (open && remove === undefined)
      remove = panels.register({ id: AGENT_PANEL_ID, title: AGENT_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: AGENT_PANEL_WIDTH, content });
    else if (!open && remove !== undefined) {
      remove();
      remove = undefined;
    }
    if (!open) saved.view.setState(false);
  };
  const unsubscribe = state.presentation.view.subscribe(sync);
  const removeControl = slots.register('look-for-me', () => (
    <AgentRunProvider value={context}>
      <LookForMeControl />
      <SavedListEntry binding={saved} />
    </AgentRunProvider>
  ));
  sync();
  return {
    entries,
    unbind: () => {
      unsubscribe();
      unsubscribeAccess();
      removeControl();
      remove?.();
      remove = undefined;
      sessions.dispose();
    },
  };
}
