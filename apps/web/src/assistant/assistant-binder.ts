import { createElement } from 'react';
import { heldAccessOf, heldUnderOf, isOutOfDate, onTagsChanged, tagsKeyOf } from '../access/held-access.js';
import { registerAiAction } from '../ai/ai-actions.js';
import { AiPanelGate } from '../ai/ai-panel-gate.js';
import { INSPECTOR_PANEL_TOP } from '../inspector/inspector-layout.js';
import { isSourceChanged } from '../state/investigation-state.js';
import type { ClientState } from '../state/client-state.js';
import type { PanelRegistry } from '../workspace/panel-registry.js';
import { AssistantPanel } from './assistant-panel.js';
import { AssistantSessionProvider, createAssistantSession, holdsNothingOfSource, registerAssistantSession, type AssistantSession, type AssistantSessionState } from './assistant-session.js';
import { ASSISTANT_COPY } from './copy.js';
import { NO_STORED_THREAD } from './stored-thread-state.js';
import { readChatAgain } from './use-shown-again.js';
import { ASSISTANT_PANEL_ID, ASSISTANT_PANEL_WIDEST_SHARE, ASSISTANT_PANEL_WIDTH } from './panel-layout.js';

/**
 * Another window of this person cleared the chat of the investigation on screen: the thread is read again from the server beside what is shown, which tells the count, and the live turns of before go while those of after stay; a read already out is dropped when it arrives. The channel is the person's own and is opened again when the person changes.
 * Stops listening when the returned function is called.
 */
export function followClearNotice(state: ClientState, session: AssistantSession): () => void {
  const { notice } = session;
  if (notice === undefined) return () => undefined;
  let stop: (() => void) | undefined;
  let listening: string | null = null;
  const follow = (): void => {
    const principalId = session.store.getState().principalId;
    if (principalId === listening) return;
    stop?.();
    stop = undefined;
    listening = principalId;
    if (principalId === null) return;
    stop = notice.listen(principalId, (investigationId) => {
      const { id, concealed } = state.investigation.getState();
      if (investigationId !== (id ?? concealed)) return;
      // a read that is out began before the clearing and is dropped when it arrives; a thread that is shown stays on screen and is read again beside it
      session.invalidated.token += 1;
      const { kind } = session.stored.getState();
      if (kind === 'failed') session.stored.setState(NO_STORED_THREAD);
      else if (kind === 'ready') {
        session.refreshing.pending = true;
        session.refresh.setState(session.refresh.getState() + 1);
      }
    });
  };
  follow();
  const unsubscribe = session.store.subscribe(follow);
  return () => {
    unsubscribe();
    stop?.();
  };
}

/** Lives outside React: the panel is registered while the assistant is open, and the thread outlives the panel. A change of investigation, masking or source clears the thread here, so an answer shown under the old state is gone before it can be seen again. */
export function bindAssistantPanel(state: ClientState, panels: PanelRegistry, session: AssistantSession = createAssistantSession()): () => void {
  const close = (): void => state.presentation.setAssistantOpen(false);
  const content = () => createElement(AiPanelGate, { close, children: createElement(AssistantSessionProvider, { value: session }, createElement(AssistantPanel, { onClose: close })) });
  let remove: (() => void) | undefined;
  const syncPanel = (): void => {
    const open = state.presentation.view.getState().assistantOpen;
    if (open && remove === undefined) remove = panels.register({ id: ASSISTANT_PANEL_ID, coversOwnContent: true, title: ASSISTANT_COPY.title, placement: { kind: 'floating', side: 'right', top: INSPECTOR_PANEL_TOP }, initialWidth: ASSISTANT_PANEL_WIDTH, widestShareOfWindow: ASSISTANT_PANEL_WIDEST_SHARE, content });
    else if (!open && remove !== undefined) {
      remove();
      remove = undefined;
    }
  };
  /** What the field holds once the chat of the same investigation is dropped: what is in it, or else what the person typed and sent and was not answered. */
  const typed = (held: AssistantSessionState): string => {
    const sent = held.turns.find((turn) => turn.chip !== true && turn.outcome.kind === 'pending' && turn.outcome.call === 'message');
    return held.input.trim() === '' && sent !== undefined ? sent.message : held.input;
  };
  let status = state.investigation.getState().record?.status;
  // an answer that named no access was taken while the record gave none: once it gives one, the server is asked to judge it
  let unjudged = false;
  const syncThread = (): void => {
    const held = session.store.getState();
    const investigation = state.investigation.getState();
    // nothing is decided while the server is asked about the investigation: its answer either brings it back or drops it
    if (investigation.concealed !== undefined) return;
    // a closed, archived or reopened investigation starts a new thread: the server cleared its own, and what the panel holds goes with it
    const now = investigation.record?.status;
    if (now !== status) {
      const changed = status !== undefined && now !== undefined;
      status = now;
      if (changed && held.investigationId === investigation.id) {
        session.clear({});
        return;
      }
    }
    const mask = state.mask.getState();
    if (held.investigationId !== investigation.id) {
      unjudged = false;
      session.clear({ investigationId: investigation.id, mask });
      return;
    }
    if (held.mask !== mask) {
      // what was typed and not sent stays through a change of masking
      session.clear({ mask, input: typed(held), notice: held.summary !== undefined ? { kind: 'masking-cleared', summary: true } : held.turns.length === 0 ? undefined : { kind: 'masking-cleared' } });
      return;
    }
    if (isSourceChanged(investigation.record?.sourceState) && (held.turns.length > 0 || held.summary !== undefined || session.stored.getState().kind !== 'idle')) session.clear({ input: typed(held), ...(held.turns.length > 0 || held.summary !== undefined ? { notice: { kind: 'source-changed' } } : {}) });
  };
  const access = heldAccessOf(state);
  /** Whether the record, as it stands, says what the source allows now. */
  const comparable = (sourceId: string | null): boolean => sourceId !== null && access.offerable(sourceId) && access.tagsOf(sourceId) !== undefined;
  // a thread read refused because the record was behind is made again once the record is here; a server that keeps disagreeing is left as a failure
  let refusals = 0;
  const drop = (why: 'changed' | 'repointed' | 'unresolved'): void => {
    unjudged = false;
    const held = session.store.getState();
    session.clear({ input: typed(held), ...(held.summary !== undefined ? { notice: { kind: 'access-changed', why } } : {}) });
  };
  session.admit = (answer) => {
    const held = session.store.getState();
    const made = { sourceId: held.investigationId === null ? null : (state.sourceOfInvestigation(held.investigationId) ?? null), under: heldUnderOf(answer) };
    const standing = access.standing(made);
    const thread = session.stored.getState();
    const content = held.summary !== undefined || held.turns.some((turn) => !holdsNothingOfSource(turn)) || (thread.kind === 'ready' && thread.thread.turns.length > 0);
    const before = held.made?.under;
    const other = held.made !== undefined && content && tagsKeyOf(before) !== tagsKeyOf(made.under);
    // while the record cannot be compared with, an answer is taken and waits, and what is held keeps its own: neither is changed, as far as can be told
    const waits = standing === 'unchecked' && !comparable(made.sourceId);
    const keeps = other && waits;
    // an answer that says nothing of the access of a source the record tags, as one replayed can, is not stored; what is held keeps its own
    const untold = standing === 'unchecked' && !waits && made.under === undefined;
    // what is held is never stamped with other access than it was made under: an answer made under another ends it, whether or not the record can say so yet
    if (isOutOfDate(standing) || untold || (other && !keeps)) {
      refusals += 1;
      if (held.made !== undefined && !untold) drop(isOutOfDate(standing) ? standing : before === undefined || made.under === undefined ? 'unresolved' : before.identity === made.under.identity ? 'changed' : 'repointed');
      access.reread();
      return false;
    }
    refusals = 0;
    // taken with nothing to compare it by: the server is asked to judge it once the record can be compared with
    if (waits && (made.under === undefined || keeps)) unjudged = true;
    if (!keeps) session.store.setState({ ...held, made });
    return true;
  };
  // open or closed: what the session holds is judged each time the person's record is read
  const syncAccess = (): void => {
    const { made } = session.store.getState();
    const standing = access.standing(made);
    if (isOutOfDate(standing)) drop(standing);
    else if (unjudged && comparable(made?.sourceId ?? null)) {
      unjudged = false;
      readChatAgain(session);
    }
    else if (refusals > 0 && refusals < 3 && session.stored.getState().kind === 'failed') session.stored.setState(NO_STORED_THREAD);
  };
  // what a turn still out has read so far was read under the access of then
  const forgetSteps = (): void => {
    const held = session.store.getState();
    if (held.turns.some((turn) => turn.outcome.kind === 'pending' && (turn.outcome.steps?.length ?? 0) > 0)) session.store.setState({ ...held, turns: held.turns.map((turn) => (turn.outcome.kind === 'pending' ? { ...turn, outcome: { ...turn.outcome, steps: [] } } : turn)) });
  };
  const stops = [onTagsChanged(state, forgetSteps), access.record.subscribe(syncAccess), state.presentation.view.subscribe(syncPanel), state.investigation.subscribe(syncThread), state.mask.subscribe(syncThread), followClearNotice(state, session)];
  const unregisterSession = registerAssistantSession(state, session);
  const unregister = registerAiAction('assistant', () => state.presentation.setAssistantOpen(!state.presentation.view.getState().assistantOpen));
  syncThread();
  syncPanel();
  return () => {
    for (const stop of stops) stop();
    unregister();
    unregisterSession();
    remove?.();
    remove = undefined;
  };
}
