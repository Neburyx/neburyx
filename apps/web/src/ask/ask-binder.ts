import { createElement } from 'react';
import { registerAiAction } from '../ai/ai-actions.js';
import type { ClientState } from '../state/client-state.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import { AskPanel } from './ask-panel.js';
import { AskSessionProvider, askSessionAfterMaskChange, createAskSession } from './ask-session.js';
import { ASK_PANEL_ID, ASK_PANEL_WIDTH } from './panel-layout.js';
import { ASK_COPY } from './copy.js';
import { AiPanelGate } from '../ai/ai-panel-gate.js';

/** Lives outside React: the panel is registered while Ask is open, and the question and answer outlive the panel. */
export function bindAskPanel(state: ClientState, panels: PanelRegistry): () => void {
  const session = createAskSession();
  const close = (): void => state.presentation.setAskOpen(false);
  const content = () => createElement(AiPanelGate, { feature: 'ask', close, children: createElement(AskSessionProvider, { value: session }, createElement(AskPanel, { onClose: close })) });
  let remove: (() => void) | undefined;
  const sync = (): void => {
    const open = state.presentation.view.getState().askOpen;
    if (open && remove === undefined) remove = panels.register({ id: ASK_PANEL_ID, title: ASK_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: ASK_PANEL_WIDTH, content });
    else if (!open && remove !== undefined) {
      remove();
      remove = undefined;
    }
  };
  const unsubscribe = state.presentation.view.subscribe(sync);
  // while the panel is open the panel's own hook clears the session and stops the question it asked; closed, nothing else would
  const unsubscribeMask = state.mask.subscribe(() => {
    if (!state.presentation.view.getState().askOpen) session.setState(askSessionAfterMaskChange(session.getState(), state.mask.getState()));
  });
  const unregister = registerAiAction('ask', () => {
    state.presentation.setSummaryOpen(false);
    state.presentation.setAskOpen(!state.presentation.view.getState().askOpen);
  });
  sync();
  return () => {
    unsubscribe();
    unsubscribeMask();
    unregister();
    remove?.();
    remove = undefined;
  };
}
