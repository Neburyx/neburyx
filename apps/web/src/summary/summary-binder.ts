import { createElement } from 'react';
import { registerAiAction } from '../ai/ai-actions.js';
import { AiPanelGate } from '../ai/ai-panel-gate.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import type { ClientState } from '../state/client-state.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import { SUMMARY_COPY } from './copy.js';
import { SUMMARY_PANEL_ID, SUMMARY_PANEL_WIDTH } from './panel-layout.js';
import { SummaryPanel } from './summary-panel.js';
import { SummarySessionProvider, createSummarySession, registerSummarySession, summarySessionAfterAccess, summarySessionAfterMaskChange } from './summary-session.js';
import { heldAccessOf } from '../access/held-access.js';
import { maskOfHeld } from '../api/purge-on-mask-change.js';

/** Lives outside React: the panel is registered while the summary is open, and the draft outlives the panel. */
export function bindSummaryPanel(state: ClientState, panels: PanelRegistry): () => void {
  const session = createSummarySession();
  const unregisterSession = registerSummarySession(state, session);
  const close = (): void => state.presentation.setSummaryOpen(false);
  const returnToGraph = (): void => {
    close();
    document.querySelector<HTMLElement>('.graph-canvas')?.focus();
  };
  const content = () => createElement(AiPanelGate, { close, children: createElement(SummarySessionProvider, { value: session }, createElement(SummaryPanel, { onClose: close, returnToGraph })) });
  let remove: (() => void) | undefined;
  const sync = (): void => {
    const open = state.presentation.view.getState().summaryOpen;
    if (open && remove === undefined) remove = panels.register({ id: SUMMARY_PANEL_ID, title: SUMMARY_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: SUMMARY_PANEL_WIDTH, content });
    else if (!open && remove !== undefined) {
      remove();
      remove = undefined;
    }
  };
  const unsubscribe = state.presentation.view.subscribe(sync);
  // while the panel is open the panel's own hook clears the session and stops the draft it makes; closed, nothing else would
  const unsubscribeMask = state.maskSettings.subscribe(() => {
    if (state.presentation.view.getState().summaryOpen) return;
    const held = session.getState();
    session.setState(summarySessionAfterMaskChange(held, maskOfHeld(state, held.investigationId)));
  });
  // open or closed: what the panel holds is judged each time the person's record is read
  const access = heldAccessOf(state);
  const unsubscribeAccess = access.record.subscribe(() => {
    const held = session.getState();
    const next = summarySessionAfterAccess(held, (made) => access.standing(made));
    if (next !== held) session.setState(next);
  });
  const unregister = registerAiAction('summarize', () => {
    state.presentation.setAskOpen(false);
    state.presentation.setSummaryOpen(!state.presentation.view.getState().summaryOpen);
  });
  const unregisterNotes = registerAiAction('notes', () => {
    state.presentation.setAskOpen(false);
    state.presentation.openSummaryNotes();
  });
  sync();
  return () => {
    unsubscribe();
    unsubscribeMask();
    unsubscribeAccess();
    unregister();
    unregisterNotes();
    unregisterSession();
    remove?.();
    remove = undefined;
  };
}
