import { createElement } from 'react';
import { AiPanelGate } from '../ai/ai-panel-gate.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import type { ClientState } from '../state/client-state.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import { SCREENING_COPY } from './copy.js';
import { SCREENING_PANEL_ID, SCREENING_PANEL_WIDTH } from './panel-layout.js';
import { ScreeningPanel } from './screening-panel.js';

/** Lives outside React: the panel is registered while a screening ID is set in the presentation state, and holds nothing of a result (a result is read again each time the panel opens). */
export function bindScreeningPanel(state: ClientState, panels: PanelRegistry): () => void {
  const close = (): void => state.presentation.closeScreening();
  const content = () => createElement(AiPanelGate, { close, children: createElement(ScreeningPanel, { onClose: close }) });
  let remove: (() => void) | undefined;
  const sync = (): void => {
    const open = state.presentation.view.getState().screeningId !== undefined;
    if (open && remove === undefined) remove = panels.register({ id: SCREENING_PANEL_ID, title: SCREENING_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: SCREENING_PANEL_WIDTH, content });
    else if (!open && remove !== undefined) {
      remove();
      remove = undefined;
    }
  };
  const unsubscribe = state.presentation.view.subscribe(sync);
  sync();
  return () => {
    unsubscribe();
    remove?.();
    remove = undefined;
  };
}
