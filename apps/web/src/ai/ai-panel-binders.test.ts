// @vitest-environment jsdom
import { createElement, type ComponentType } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientProvider } from '../api/client-context.js';
import type { ApiClient } from '../api/client.js';
import { bindAssistantPanel } from '../assistant/assistant-binder.js';
import { createAssistantSession } from '../assistant/assistant-session.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { key, node, ref } from '../state/test-data.js';
import { bindSummaryPanel } from '../summary/summary-binder.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { createPanelRegistry, type PanelRegistry } from '../workspace/panel-registry.js';
import { createToolRegistry, ToolsProvider } from '../workspace/tool-registry.js';

const unbind: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of unbind.splice(0)) stop();
});

interface BoundPanel {
  readonly bind: (state: ClientState, panels: PanelRegistry) => () => void;
  readonly open: (state: ClientState) => void;
  readonly isOpen: (state: ClientState) => boolean;
}

const PANELS: readonly (readonly [string, BoundPanel])[] = [
  ['case summary', { bind: bindSummaryPanel, open: (state) => state.presentation.setSummaryOpen(true), isOpen: (state) => state.presentation.view.getState().summaryOpen }],
  ['Assistant', { bind: (state, panels) => bindAssistantPanel(state, panels, createAssistantSession(null)), open: (state) => state.presentation.setAssistantOpen(true), isOpen: (state) => state.presentation.view.getState().assistantOpen }],
];

/** Draws the panel as it was left open in the window state, for `person`, over a client that records every request a panel can make. */
async function draw(panel: BoundPanel, person: ReturnType<typeof me>) {
  const state = createClientState();
  state.show(
    { id: 'inv-1', sourceId: 'a', record: { title: 'Linked accounts', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('a')], nodeRefs: [ref('a', 'type-a', 'ent-1')], edgeRefs: [] },
    [{ key: key('a'), result: { sourceId: 'a', nodes: [node('a', 'ent-1')], edges: [] } }],
  );
  const panels = createPanelRegistry();
  unbind.push(panel.bind(state, panels));
  panel.open(state);
  const content: ComponentType | undefined = panels.view.getState()[0]?.content;
  if (content === undefined) throw new Error('no panel was registered');
  const never = () => new Promise<never>(() => undefined);
  const requests = { summarize: vi.fn(never), readAiNotes: vi.fn(never), assistantThread: vi.fn(never), assistantTurn: vi.fn(never), readRefs: vi.fn(never) };
  const client: ApiClient = { ...clientWith({ me: person, sources: [], aiStatus: aiStatus({ summary: true, assistant: 800 }) }), ...requests };
  const shell = createElement(ShellDataProvider, { store: createShellData(client), children: createElement(ToolsProvider, { registry: createToolRegistry(), children: createElement(content) }) });
  const view = render(createElement(ClientStateProvider, { state, children: createElement(ApiClientProvider, { client, children: shell }) }));
  await act(async () => undefined);
  const requested = () => Object.entries(requests).flatMap(([name, spy]) => (spy.mock.calls.length > 0 ? [name] : []));
  return { state, view, requested };
}

describe.each(PANELS)('a %s panel left open in the window state', (_name, panel) => {
  it('is closed, draws nothing and requests nothing for a person whose role may not use AI features', async () => {
    const h = await draw(panel, me({ capabilities: ['explore'] }));
    expect(h.view.container.textContent).toBe('');
    expect(h.requested()).toEqual([]);
    expect(panel.isOpen(h.state)).toBe(false);
  });

  it('is drawn, left open and reads for a person who may', async () => {
    const h = await draw(panel, me());
    expect(h.view.container.textContent).not.toBe('');
    expect(h.requested().length).toBeGreaterThan(0);
    expect(panel.isOpen(h.state)).toBe(true);
  });
});
