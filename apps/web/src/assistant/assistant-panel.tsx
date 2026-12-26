import { useStanding, useStaysOnScreen, heldAccessOf, useOffers } from '../access/held-access.js';
import { useRestricted } from '../access/use-recheck.js';
import { heldLine, HeldNotice } from '../access/held-notice.js';
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';
import { useApiClient } from '../api/client-context.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { usePanelSize } from '../workspace/panel-host.js';
import { useAiAvailabilityWhenProvided, usePrincipalIdWhenProvided } from '../shell/shell-data.js';
import { ASSISTANT_PANEL_ID, ASSISTANT_PANEL_WIDE_SIZE, ASSISTANT_PANEL_WIDTH } from './panel-layout.js';
import { ClearChatDialog } from './clear-chat-dialog.js';
import { ASSISTANT_COPY, hintText, tooLongText, TOO_LONG_NOTE, wordsSpoken, wordsText } from './copy.js';
import { isStoppedRead } from './failure-kinds.js';
import { READ_STOPPED_TITLE } from '../ask/copy.js';
import { MaskingCard, NewThreadCard, StandingNote } from './thread-notices.js';
import { lastLineOf, StoredTurns } from './stored-turns.js';
import { useAssistantSession, holdsNothingOfSource, type Turn } from './assistant-session.js';
import { loseAccess } from './thread-reconcile.js';
import { useThreadSync } from './use-thread-sync.js';
import { PoppedOutNote } from './popped-out-note.js';
import { NO_STORED_THREAD } from './stored-thread-state.js';
import { boundElementsOf } from './stored-answer.js';
import { useOpenAtEnd } from './open-at-end.js';
import { useKeepPlaceWhileCollapsed } from './use-keep-place.js';
import { useRefReads } from './stored-reads.js';
import { useCheckAgain, useRereadWhenShown, useStoredThread } from './stored-thread.js';
import { SummaryContext } from './summary-context.js';
import { useChatReadAgain, useSummaryShownAgain } from './use-shown-again.js';
import { TurnView, stepSentenceOf } from './turn-cards.js';
import { useSuggestions } from './suggestions.js';
import { EmptyThread, PageHeader } from './page-parts.js';
import { useAssistant } from './use-assistant.js';
import { PopOutButton } from './pop-out-button.js';
import { PopOutNote } from './pop-out-notes.js';
import { usePopOutNote } from './use-pop-out-note.js';
import { useInspectorOpen, useNarrowWhenInspectorOpens } from './yield-to-inspector.js';
import { useQuietTipsAfterLayoutChange } from './use-quiet-tips.js';
import { popOut } from '../windows/pop-out.js';
import { useOtherWindowRoles, useWindowChannelAvailable } from '../windows/use-window-channel.js';
import { LoadingBlock, ThreadShape } from '../waiting.js';
import { IconLabel } from '../shell/ui-icon.js';

function Chat() {
  return (
    <svg aria-hidden="true" className="ask-sparkle assistant-head-icon" viewBox="0 0 10 9.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" overflow="visible">
      <path d="M1 0h8c0.667 0 1 0.333 1 1v5c0 0.667-0.333 1-1 1h-3.8l-2.7 2.6v-2.6h-1.5c-0.667 0-1-0.333-1-1v-5c0-0.667 0.333-1 1-1z" />
    </svg>
  );
}

function IntroIcon() {
  return (
    <svg aria-hidden="true" className="assistant-intro-icon" viewBox="0 0 16.667 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" overflow="visible">
      <path d="M1.667 0h13.333c1.111 0 1.667 0.556 1.667 1.667v8.333c0 1.111-0.556 1.667-1.667 1.667h-6.333l-4.5 4.333v-4.333h-2.5c-1.111 0-1.667-0.556-1.667-1.667v-8.333c0-1.111 0.556-1.667 1.667-1.667z" />
    </svg>
  );
}

function WideIcon() {
  return (
    <svg aria-hidden="true" className="assistant-wide-icon" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
      <path d="M1.5 4.5v-3h3M7.5 1.5h3v3M10.5 7.5v3h-3M4.5 10.5h-3v-3" />
    </svg>
  );
}

function WideButton() {
  const { presentation } = useClientState();
  const size = usePanelSize();
  const inspectorOpen = useInspectorOpen();
  if (size === undefined) return null;
  const canWiden = size.limits.max > ASSISTANT_PANEL_WIDTH;
  const wide = canWiden && size.width >= size.limits.max;
  const blocked = inspectorOpen && !wide;
  const toggle = (): void => (wide ? presentation.clearPanelSize(ASSISTANT_PANEL_ID) : presentation.setPanelSize(ASSISTANT_PANEL_ID, ASSISTANT_PANEL_WIDE_SIZE));
  return (
    <button type="button" className="assistant-wide" aria-label={wide ? ASSISTANT_COPY.normalWidth : blocked ? ASSISTANT_COPY.wideBlocked : ASSISTANT_COPY.wide} data-tip={wide ? ASSISTANT_COPY.normalWidth : blocked ? ASSISTANT_COPY.wideBlocked : ASSISTANT_COPY.wide} aria-pressed={wide} disabled={!canWiden} aria-disabled={blocked ? true : undefined} onClick={blocked ? undefined : toggle}>
      <WideIcon />
    </button>
  );
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" className="assistant-clear-icon" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 3.2h8M4.6 3.2V1.8h2.8v1.4M3.2 3.2l.4 6.4h4.8l.4-6.4M5 5v3M7 5v3" />
    </svg>
  );
}

function focusAssistantControl(): void {
  const controls = [...document.querySelectorAll<HTMLElement>('.header-ai')];
  controls.find((control) => control.textContent?.trim().startsWith(ASSISTANT_COPY.title))?.focus();
}

function focusInside(element: HTMLElement | null | undefined, thread: HTMLElement | null, turn?: HTMLElement | null): void {
  if (!element) return;
  element.focus({ preventScroll: true });
  if (!thread || !turn || !thread.contains(turn)) return;
  thread.scrollTop += turn.getBoundingClientRect().top - thread.getBoundingClientRect().top;
}

function Compose({ page, children }: { readonly page: boolean; readonly children: React.ReactNode }) {
  return page ? <div className="assistant-compose">{children}</div> : <>{children}</>;
}

function Intro({ limit }: { readonly limit: number | undefined }) {
  const suggestions = useSuggestions(limit);
  return (
    <div className="assistant-intro">
      <IntroIcon />
      <h3>{ASSISTANT_COPY.introTitle}</h3>
      <p>{ASSISTANT_COPY.intro}</p>
      <div className="assistant-examples">
        <p>{ASSISTANT_COPY.forExample}</p>
        <ul>
          {suggestions.map((suggestion) => (
            <li key={suggestion.question}>{`“${suggestion.label}”`}</li>
          ))}
        </ul>
      </div>
      <p className="ask-note">{ASSISTANT_COPY.introNote}</p>
    </div>
  );
}

function NotAvailable() {
  return (
    <div className="assistant-unavailable">
      <section className="ask-failure ask-failure-caution">
        <h3>{ASSISTANT_COPY.unavailableTitle}</h3>
        <p>{ASSISTANT_COPY.unavailableBody}</p>
      </section>
      <p className="ask-note">{ASSISTANT_COPY.unavailableNote}</p>
      <p className="ask-note">{ASSISTANT_COPY.unavailableManual}</p>
    </div>
  );
}

export type AssistantVariant = 'panel' | 'page';

const NONE_STORED: readonly never[] = [];

export function AssistantPanel({ onClose }: { readonly onClose: () => void }) {
  return <AssistantSurface variant="panel" onClose={onClose} />;
}

/** The thread, the cards and the composer of the Assistant, drawn in the floating panel and on the page: one set of components, one session. */
export function AssistantSurface({ variant, onClose }: { readonly variant: AssistantVariant; readonly onClose?: () => void }) {
  const page = variant === 'page';
  const model = useAssistant();
  const availability = useAiAvailabilityWhenProvided('assistant');
  const stored = useStoredThread(availability === 'available');
  useRereadWhenShown(availability === 'available');
  const checkAgain = useCheckAgain();
  const session = useAssistantSession();
  const client = useApiClient();
  const clientState = useClientState();
  const investigationId = useStoreSelector(clientState.investigation, (investigation) => investigation.id);
  const principalId = usePrincipalIdWhenProvided();
  const [confirming, setConfirming] = useState<{ readonly investigationId: string; readonly principalId: string; readonly epoch: number } | undefined>(undefined);
  const [clearedNote, setClearedNote] = useState(false);
  const otherWindows = useOtherWindowRoles();
  const channelAvailable = useWindowChannelAvailable();
  const pageElsewhere = otherWindows.has('assistant');
  const popOutNote = usePopOutNote(pageElsewhere);
  const [showHere, setShowHere] = useState(false);
  const collapsed = !page && pageElsewhere && !showHere;
  const tipsQuiet = useQuietTipsAfterLayoutChange(collapsed);
  const narrowedNote = useNarrowWhenInspectorOpens(!page && !collapsed);
  const wasCollapsed = useRef(false);
  const focusLost = useRef(false);
  const clearButton = useRef<HTMLButtonElement>(null);
  const off = stored.kind === 'off';
  const available = availability === 'available' && !off;
  const unavailable = availability === 'unavailable' || off;
  const field = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const { turns, notice, input, summary: attached, made } = model.state;
  const sync = useThreadSync(collapsed, turns);
  const storedTurns = stored.kind === 'ready' ? stored.thread.turns : [];
  const holds = made !== undefined && (turns.length > 0 || storedTurns.length > 0 || attached !== undefined);
  const held = useStanding(clientState, made, holds);
  const stays = useStaysOnScreen(clientState, made, held.standing);
  // what is on screen stays while the source has no tag; what arrives meanwhile, or is shown again, waits
  const judging = holds && held.standing !== 'current';
  const sourced = (turn: Turn): boolean => turn.outcome.kind !== 'pending' && !holdsNothingOfSource(turn);
  const thread = stored.kind === 'ready' && storedTurns.length > 0 ? stored.thread : undefined;
  const kept = [thread, attached?.sentences, ...turns.filter(sourced).map((turn) => turn.outcome)].filter((item) => stays.kept(item)).length > 0;
  // nothing held is drawn before the record is read again, nor while it cannot be checked
  const withheld = judging && !kept ? held.standing : undefined;
  const shownStored = judging && !stays.kept(thread) ? [] : storedTurns;
  const shownTurns = judging ? turns.filter((turn) => !sourced(turn) || stays.kept(turn.outcome)) : turns;
  const summaryWaits = judging && attached !== undefined && !stays.kept(attached.sentences);
  // a summary that is attached goes with the next message, so none is sent while it cannot be shown
  const holdsSend = attached?.status === 'attached' && (withheld !== undefined || summaryWaits);
  const someWaits = withheld === undefined && (shownStored.length < storedTurns.length || shownTurns.length < turns.length || summaryWaits);
  const onScreen = withheld === undefined && !off && !collapsed;
  stays.drew(onScreen ? [shownStored.length > 0 ? thread : undefined, summaryWaits ? undefined : attached?.sentences, ...shownTurns.map((turn) => turn.outcome)] : []);
  // a chat that was popped out and is shown here again is shown again as much as a panel that was closed
  const wasPoppedOut = useRef(collapsed);
  useLayoutEffect(() => {
    if (wasPoppedOut.current && !collapsed && holds) held.again();
    wasPoppedOut.current = collapsed;
  }, [collapsed]);
  const restricted = useRestricted(clientState, made?.sourceId);
  useChatReadAgain(session, { restricted, hidden: off || collapsed || withheld !== undefined, unchecked: collapsed || withheld === 'unchecked' });
  const summaryDropped = useSummaryShownAgain(attached, {
    restricted,
    hidden: off || collapsed || withheld !== undefined || summaryWaits || availability === 'unavailable',
    unchecked: collapsed || withheld === 'unchecked',
    drop: () => session.store.setState({ ...session.store.getState(), summary: undefined, notice: { kind: 'access-changed', why: 'unresolved' } }),
  });
  const summary = summaryDropped ? undefined : attached;
  // only what is drawn is read for by reference
  const readFor = withheld === undefined && shownStored.length > 0 ? storedTurns : NONE_STORED;
  const bound = useMemo(() => boundElementsOf(readFor.flatMap((turn) => (turn.answer === undefined ? [] : [turn.answer]))), [readFor]);
  // while the record cannot be compared with, what a turn still out reads is not shown
  const { offerable } = useOffers();
  const comparable = model.sourceId === null || offerable(model.sourceId);
  const drawnTurns = comparable ? shownTurns : shownTurns.map((turn) => (turn.outcome.kind === 'pending' ? { ...turn, outcome: { ...turn.outcome, steps: [] } } : turn));
  const reads = useRefReads(bound, stored.kind === 'ready' && !off);
  useOpenAtEnd(body, stored.kind === 'ready' && !off && storedTurns.length > 0 && investigationId !== null ? `${investigationId}:${storedTurns[0]?.id ?? ''}` : undefined, turns.length);
  useKeepPlaceWhileCollapsed(body, collapsed, storedTurns.length + turns.length);
  const showNewThread = stored.kind === 'ready' && turns.length === 0 && storedTurns.length === 0 && stored.thread.previousThreadClearedAt !== null && notice?.kind !== 'masking-cleared' && notice?.kind !== 'access-lost';
  const pageEmpty = page && !unavailable && stored.kind === 'ready' && turns.length === 0 && storedTurns.length === 0 && notice?.kind !== 'access-lost' && notice?.kind !== 'masking-cleared';
  // the intro waits for the read of the earlier chat: while it is out, or about to start (the person, the investigation and the source are known and the assistant is available)
  const readIsComing = stored.kind === 'loading' || (stored.kind === 'idle' && availability === 'available' && !model.sourceChanged && investigationId !== null && principalId !== undefined);
  const lastOutcome = turns[turns.length - 1]?.outcome;
  const stoppedFailure = lastOutcome?.kind === 'failed' ? lastOutcome.failure : lastOutcome?.kind === 'clarification' ? lastOutcome.failed?.failure : undefined;
  const readStopped = stoppedFailure !== undefined && isStoppedRead(stoppedFailure);
  const pending = turns.some((turn) => turn.outcome.kind === 'pending');
  const hasThread = !off && investigationId !== null && principalId !== undefined && (storedTurns.length > 0 || turns.length > 0);
  useEffect(() => {
    if (turns.length > 0) setClearedNote(false);
  }, [turns.length]);
  useEffect(() => {
    if (clearedNote) focusInside(field.current, null);
  }, [clearedNote]);
  // the clearing belongs to the person and investigation it was confirmed for: a completion that arrives after the panel moved on to another does not touch the thread now on screen
  const isElsewhere = (scope: NonNullable<typeof confirming>): boolean => {
    const now = session.store.getState();
    return (now.investigationId !== null && now.investigationId !== scope.investigationId) || (now.principalId !== null && now.principalId !== scope.principalId);
  };
  const cleared = (scope: NonNullable<typeof confirming>): void => {
    session.notice?.announce(scope.principalId, scope.investigationId);
    sync.announceChanged();
    setConfirming(undefined);
    if (isElsewhere(scope) || session.store.getState().epoch !== scope.epoch) return;
    session.clear({});
    session.stored.setState({ kind: 'ready', thread: { turns: [], earlierTurns: 0, previousThreadClearedAt: null } });
    setClearedNote(true);
  };
  // access that is lost holds for the person and investigation whatever else cleared the thread meanwhile, so no epoch is compared
  const accessLost = (scope: NonNullable<typeof confirming>): void => {
    // the other windows are told to read again, and their read finds the same
    session.notice?.announce(scope.principalId, scope.investigationId);
    setConfirming(undefined);
    if (isElsewhere(scope)) return;
    loseAccess(session);
    queueMicrotask(() => focusInside(field.current, null));
  };
  const pressPopOut = (): void => {
    if (investigationId === null) return;
    const result = popOut(investigationId, { open: (url, name) => window.open(url, name), pageOpenElsewhere: () => pageElsewhere, channelAvailable: () => channelAvailable });
    popOutNote.show(result === 'refused' || result === 'unreachable' ? result : undefined);
    if (result === 'unreachable') setShowHere(false);
  };
  const noteLostFocus = useCallback(() => {
    focusLost.current = true;
  }, []);
  useEffect(() => {
    if (!pageElsewhere) setShowHere(false);
  }, [pageElsewhere]);
  useEffect(() => {
    if (collapsed) {
      wasCollapsed.current = true;
      return;
    }
    if (!wasCollapsed.current) return;
    wasCollapsed.current = false;
    if (focusLost.current) {
      focusLost.current = false;
      focusInside(field.current, null);
    }
  }, [collapsed]);
  const askToClear = (): void => {
    if (investigationId !== null && principalId !== undefined) setConfirming({ investigationId, principalId, epoch: session.store.getState().epoch });
  };
  const closeConfirm = (): void => {
    setConfirming(undefined);
    queueMicrotask(() => clearButton.current?.focus());
  };
  useEffect(() => {
    const thread = body.current;
    if (model.focus.target === 'input') focusInside(field.current, null);
    else {
      const turn = thread?.querySelector<HTMLElement>(`[data-assistant-turn="${model.focus.target}"]`);
      focusInside(turn?.querySelector<HTMLElement>('[data-ask-focus]'), thread, turn);
    }
  }, [model.focus]);
  useEffect(() => {
    if (model.canCancel) cancel.current?.focus();
  }, [model.canCancel]);
  const canSend = model.canSend && available && !holdsSend;
  const limit = model.limit;
  // the one live region of the panel says the step in progress when the server reports one, and the waiting sentence until then
  const step = (comparable ? turns : []).flatMap((turn) => (turn.outcome.kind === 'pending' ? (turn.outcome.steps ?? []).slice(-1) : []))[0];
  const announced = pending ? (step === undefined ? ASSISTANT_COPY.working : stepSentenceOf(step)) : '';
  const close = (): void => {
    onClose?.();
    focusAssistantControl();
  };
  // what is drawn right above the notice of a dropped summary
  const lineAbove = withheld === 'unchecked' ? heldLine(withheld) : withheld === undefined && !unavailable && turns.length === 0 ? lastLineOf(storedTurns) : undefined;
  const tooLongNotice = notice?.kind === 'too-long' ? notice : model.tooLong && limit !== undefined ? { kind: 'too-long' as const, words: model.words, limit } : undefined;
  const actions = {
    sourceId: model.sourceId ?? '',
    canAdd: model.canAdd,
    retry: model.retry,
    continueRun: model.continueRun,
    askAgain: model.askAgain,
    addToGraph: model.addToGraph,
    cancelClarification: model.cancelClarification,
    pickCandidate: model.pickCandidate,
    pressFollowUp: model.pressFollowUp,
    decide: model.decide,
    cancelWaiting: model.cancelWaiting,
    followUpsTurn: model.followUpsTurn,
    busy: model.busy || holdsSend,
  };

  return (
    <div
      className={page ? 'ask-panel assistant-panel assistant-surface-page' : 'ask-panel assistant-panel'}
      data-popped-out={collapsed ? 'true' : undefined}
      data-tips-quiet={tipsQuiet ? 'true' : undefined}
      onKeyDown={(event) => {
        if (page || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      {page ? <PageHeader clearButton={clearButton} hasThread={hasThread} pending={pending} onClear={askToClear} /> : (
        <header className="ask-head">
          <Chat />
          <div className="ask-head-text">
            <h2>{ASSISTANT_COPY.title}</h2>
            <p>{model.title}</p>
          </div>
          {readStopped ? <p className="assistant-head-status">{READ_STOPPED_TITLE}</p> : null}
          <div className="assistant-head-actions">
            <WideButton />
            <PopOutButton pressed={pageElsewhere} onPress={pressPopOut} />
            {hasThread && !collapsed ? (
              <button ref={clearButton} type="button" className="assistant-clear" aria-label={ASSISTANT_COPY.clearChat} data-tip={ASSISTANT_COPY.clearChat} disabled={pending} onClick={askToClear}>
                <TrashIcon />
              </button>
            ) : null}
            <button type="button" className="ask-close" aria-label={ASSISTANT_COPY.close} data-tip={ASSISTANT_COPY.close} onClick={close}>
              ×
            </button>
          </div>
        </header>
      )}
      {popOutNote.note === undefined ? null : <PopOutNote kind={popOutNote.note} investigationId={investigationId} />}
      <p className="visually-hidden" role="status" aria-live="polite">
        {clearedNote ? ASSISTANT_COPY.cleared : announced}
      </p>
      <p className="visually-hidden" aria-live="polite" data-narrowed-note>
        {narrowedNote ?? ''}
      </p>
      {confirming === undefined ? null : <ClearChatDialog send={() => client.clearAssistantThread(confirming.investigationId)} onCleared={() => cleared(confirming)} onAccessLost={() => accessLost(confirming)} onClose={closeConfirm} />}
      {collapsed ? <PoppedOutNote onShow={() => {
        popOutNote.clear();
        setShowHere(true);
      }} onFocusLost={noteLostFocus} /> : null}
      <div className="ask-body assistant-body" ref={body} hidden={collapsed}>
        {unavailable ? <NotAvailable /> : showNewThread ? <NewThreadCard /> : null}
        {!unavailable && stored.kind === 'loading' ? (
          <LoadingBlock sentence={ASSISTANT_COPY.storedLoading}>
            <ThreadShape />
          </LoadingBlock>
        ) : null}
        {!unavailable && stored.kind === 'failed' ? (
          <p className="ask-note" role="alert">
            {ASSISTANT_COPY.storedFailed}{' '}
            <button type="button" className="ask-continue" onClick={() => session.stored.setState(NO_STORED_THREAD)}>
              {ASSISTANT_COPY.tryAgain}
            </button>
          </p>
        ) : null}
        {withheld === 'unchecked' || someWaits ? <HeldNotice why="unchecked" onRetry={someWaits ? heldAccessOf(clientState).reread : held.again} /> : null}
        {!unavailable && withheld === undefined && shownStored.length > 0 ? <StoredTurns turns={shownStored} earlier={stored.kind === 'ready' ? stored.thread.earlierTurns : 0} reads={reads} drawsValues={bound.length > 0} checkAgain={checkAgain} /> : null}
        {!unavailable && withheld === undefined && !summaryWaits && summary !== undefined ? <SummaryContext summary={summary} /> : null}
        {pageEmpty ? <EmptyThread send={model.sendText} busy={model.busy || !available || model.sourceChanged || holdsSend} limit={limit} /> : page || unavailable || turns.length > 0 || storedTurns.length > 0 || showNewThread || readIsComing ? null : <Intro limit={limit} />}
        {!unavailable && withheld === undefined && turns.length > 0 ? (
          <ol className="assistant-thread" aria-label={ASSISTANT_COPY.thread}>
            {drawnTurns.map((turn) => (
              <TurnView key={turn.id} turn={turn} actions={actions} />
            ))}
          </ol>
        ) : null}
        {notice?.kind === 'access-changed' && heldLine(notice.why) !== lineAbove ? <HeldNotice why={notice.why} announced /> : null}
        {notice?.kind === 'access-lost' ? <p className="ask-note" role="alert">{ASSISTANT_COPY.accessLost}</p> : null}
        {notice?.kind === 'masking-cleared' ? <MaskingCard summary={notice.summary === true} /> : null}
        {model.viewTooLarge || notice?.kind === 'view-too-large' ? <p className="ask-note" role="alert">{ASSISTANT_COPY.viewTooLarge}</p> : null}
      </div>
      <form
        hidden={collapsed}
        className="ask-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) model.send();
        }}
      >
        {summary?.status === 'attached' && !unavailable ? (
          <p className="assistant-asking">
            <span className="summary-tag summary-tag-accent">{ASSISTANT_COPY.summaryAsking}</span>
            <button type="button" className="assistant-asking-remove" aria-label={ASSISTANT_COPY.summaryRemove} onClick={model.removeSummary}>
              ×
            </button>
          </p>
        ) : null}
        <Compose page={page}>
        <label htmlFor="assistant-message" className="visually-hidden">
          {ASSISTANT_COPY.fieldLabel}
        </label>
        <textarea
          id="assistant-message"
          ref={field}
          rows={1}
          value={unavailable ? '' : input}
          readOnly={pending}
          aria-disabled={pending ? true : undefined}
          disabled={!available}
          className={tooLongNotice === undefined ? undefined : 'assistant-over'}
          placeholder={unavailable ? ASSISTANT_COPY.unavailableField : pending ? ASSISTANT_COPY.waitingPlaceholder : summary?.status === 'attached' ? ASSISTANT_COPY.summaryPlaceholder : page ? ASSISTANT_COPY.pagePlaceholder(model.title) : ASSISTANT_COPY.placeholder}
          aria-invalid={tooLongNotice !== undefined}
          aria-describedby={unavailable ? "assistant-counter assistant-keys" : "assistant-counter assistant-keys assistant-standing"}
          onChange={(event) => model.setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) model.send();
            }
          }}
        />
        {tooLongNotice === undefined ? null : (
          <p className="ask-note assistant-over-text" role="alert">
            {tooLongText(tooLongNotice.words, tooLongNotice.limit)}
          </p>
        )}
        <div className="ask-form-row">
          <span id="assistant-counter" className={tooLongNotice === undefined ? 'ask-counter' : 'ask-counter ask-counter-limit'} aria-label={limit === undefined ? undefined : wordsSpoken(model.words, limit)}>
            {limit === undefined ? '' : wordsText(model.words, limit)}
          </span>
          {model.canCancel ? (
            <button key="cancel" ref={cancel} type="button" className="ask-send ask-send-cancel" onClick={model.cancel}>
              {ASSISTANT_COPY.cancel}
            </button>
          ) : (
            <button key="send" type="submit" className="ask-send" disabled={!canSend}>
              <IconLabel icon="triangle-right">{ASSISTANT_COPY.send}</IconLabel>
            </button>
          )}
        </div>
        </Compose>
        <p id="assistant-keys" className={model.canCancel || unavailable || tooLongNotice !== undefined ? 'ask-keys' : 'ask-keys visually-hidden'}>
          {model.canCancel ? ASSISTANT_COPY.cancelHint : unavailable ? ASSISTANT_COPY.unavailableSend : tooLongNotice !== undefined ? TOO_LONG_NOTE : limit === undefined ? '' : hintText(limit)}
        </p>
        {unavailable ? null : page ? <p className="assistant-page-note">{ASSISTANT_COPY.pageNote}</p> : <StandingNote />}
        {model.sourceChanged ? <p className="ask-note">{ASSISTANT_COPY.sourceChanged}</p> : null}
      </form>
    </div>
  );
}
