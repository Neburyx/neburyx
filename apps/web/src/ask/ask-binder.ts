import { createElement } from 'react';
import { registerAiAction } from '../ai/ai-actions.js';
import { AiPanelGate } from '../ai/ai-panel-gate.js';
import type { ClientState } from '../state/client-state.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import { AskPanel } from './ask-panel.js';
import { AskSessionProvider, askSessionAfterAccess, askSessionAfterMaskChange, createAskSession } from './ask-session.js';
import { heldAccessOf } from '../access/held-access.js';
import { ASK_PANEL_ID, ASK_PANEL_WIDTH } from './panel-layout.js';
import { ASK_COPY } from './copy.js';
import { maskOfHeld } from '../api/purge-on-mask-change.js';

/** Lives outside React: the panel is registered while Ask is open, and the question and answer outlive the panel. */
export function bindAskPanel(state: ClientState, panels: PanelRegistry): () => void {
  const session = createAskSession();
  const close = (): void => state.presentation.setAskOpen(false);
  const content = () => createElement(AiPanelGate, { close, children: createElement(AskSessionProvider, { value: session }, createElement(AskPanel, { onClose: close })) });
  let remove: (() => void) | undefined;
  const sync = (): void => {
    const open = state.presentation.view.getState().askOpen;
    if (open && remove === undefined) remove = panels.register({ id: ASK_PANEL_ID, coversOwnContent: true, title: ASK_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: ASK_PANEL_WIDTH, content });
    else if (!open && remove !== undefined) {
      remove();
      remove = undefined;
    }
  };
  const unsubscribe = state.presentation.view.subscribe(sync);
  // while the panel is open the panel's own hook clears the session and stops the question it asked; closed, nothing else would
  const unsubscribeMask = state.maskSettings.subscribe(() => {
    if (state.presentation.view.getState().askOpen) return;
    const held = session.getState();
    session.setState(askSessionAfterMaskChange(held, maskOfHeld(state, held.investigationId)));
  });
  // open or closed: what the panel holds is judged each time the person's record is read
  const access = heldAccessOf(state);
  const unsubscribeAccess = access.record.subscribe(() => {
    const held = session.getState();
    const next = askSessionAfterAccess(held, (made) => access.standing(made));
    if (next !== held) session.setState(next);
  });
  const unregister = registerAiAction('ask', () => {
    state.presentation.setSummaryOpen(false);
    state.presentation.setAskOpen(!state.presentation.view.getState().askOpen);
  });
  sync();
  return () => {
    unsubscribe();
    unsubscribeMask();
    unsubscribeAccess();
    unregister();
    remove?.();
    remove = undefined;
  };
}
