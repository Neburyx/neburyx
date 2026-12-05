import { describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { bindScreeningPanel } from './screening-binder.js';
import { SCREENING_PANEL_ID } from './panel-layout.js';
import { ID } from './screening-fixtures.js';

const ids = (panels: ReturnType<typeof createPanelRegistry>): string[] => panels.view.getState().map((entry) => entry.id);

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
