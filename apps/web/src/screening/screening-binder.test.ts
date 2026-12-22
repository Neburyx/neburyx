import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientProvider } from '../api/client-context.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { bindScreeningPanel } from './screening-binder.js';
import { SCREENING_PANEL_ID } from './panel-layout.js';
import { ID } from './screening-fixtures.js';

const ids = (panels: ReturnType<typeof createPanelRegistry>): string[] => panels.view.getState().map((entry) => entry.id);

afterEach(cleanup);

describe('a Screening panel left open for a person who may not be shown it', () => {
  it.each([
    ['their role may not use AI features', me({ capabilities: ['explore'] }), false],
    ['who they are cannot be read', undefined, true],
  ] as const)('mounts nothing and reads nothing where %s', async (_label, person, leftOpen) => {
    const state = createClientState();
    state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'Linked accounts', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    const panels = createPanelRegistry();
    const stop = bindScreeningPanel(state, panels);
    state.presentation.openScreening(ID);
    const content = panels.view.getState()[0]?.content;
    if (content === undefined) throw new Error('no panel was registered');
    const readScreening = vi.fn();
    const client = { ...clientWith({ ...(person === undefined ? {} : { me: person }), sources: [], aiStatus: aiStatus({ assistant: 800 }) }), readScreening };
    const shell = createElement(ShellDataProvider, { store: createShellData(client), children: createElement(content) });
    const view = render(createElement(ClientStateProvider, { state, children: createElement(ApiClientProvider, { client, children: shell }) }));
    await act(async () => undefined);
    expect(view.container.textContent).toBe('');
    expect(readScreening).not.toHaveBeenCalled();
    expect(state.presentation.view.getState().screeningId !== undefined).toBe(leftOpen);
    stop();
  });
});

describe('the Screening panel in the workspace', () => {
  it('is registered while a screening ID is set and removed when it is cleared', () => {
    const state = createClientState();
    const panels = createPanelRegistry();
    const stop = bindScreeningPanel(state, panels);
    expect(ids(panels)).not.toContain(SCREENING_PANEL_ID);
    state.presentation.openScreening(ID);
    expect(ids(panels)).toContain(SCREENING_PANEL_ID);
    state.presentation.closeScreening();
    expect(ids(panels)).not.toContain(SCREENING_PANEL_ID);
    stop();
  });

  it('closes the Ask, assistant and summary panels as it opens, and they close it as they open', () => {
    const state = createClientState();
    state.presentation.setSummaryOpen(true);
    state.presentation.openScreening(ID);
    const view = () => state.presentation.view.getState();
    expect(view().summaryOpen).toBe(false);
    expect(view().screeningId).toBe(ID);
    state.presentation.setAssistantOpen(true);
    expect(view().screeningId).toBeUndefined();
    state.presentation.openScreening(ID);
    state.presentation.setSummaryOpen(true);
    expect(view().screeningId).toBeUndefined();
    state.presentation.openScreening(ID);
    state.presentation.setAskOpen(true);
    expect(view().screeningId).toBeUndefined();
  });

  it('is closed when the source is unbound', () => {
    const state = createClientState();
    state.bindSource('a');
    state.presentation.openScreening(ID);
    state.unbindSource();
    expect(state.presentation.view.getState().screeningId).toBeUndefined();
  });
});
