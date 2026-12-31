import { mayReturn, sendsHeld, stepsOf, useChatUse, type ShownStep } from '../access/chat-held.js';
import { heldAccessOf } from '../access/held-access.js';
import type { TurnStep } from '../api/turn-stream.js';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ASSISTANT_VIEW_KEYS_MAX, type AssistantTurnAnswer, type AssistantTurnRequest, type ScreeningNote } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure, ApiResult } from '../api/client.js';
import { addResultToGraph } from '../patterns/add-to-graph.js';
import { addableOf } from '../ask/result-model.js';
import { askFailureWords } from '../ask/ask-failure.js';
import { useAssistantWordLimitWhenProvided, usePrincipalIdWhenProvided, useRereadAiWhenProvided, useWhenAiTurnsOff } from '../shell/shell-data.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { useClientState, useSessionMask, useVisibleGraph } from '../state/context.js';
import { drawnKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import { useExpandStoreWhenProvided } from '../workspace/expand-context.js';
import type { Answered } from '../ask/ask-session.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { citationEntries, type CitationEntry } from '../summary/summary-model.js';
import { isAskAnswer, useAssistantSession, type AssistantSessionState, type Failure, type FollowUp, type Outcome, type Retry, type Turn, type ViewAnswer, type Waiting } from './assistant-session.js';
import { followUpLabel } from './follow-up-label.js';
import { countWords } from './words.js';
import { isAssistantOff } from './failure-kinds.js';
import { useShownTitle } from '../access/use-covered.js';

const MILLISECONDS_A_SECOND = 1000;

/** A refusal that says the investigation or its source is no longer the person's: what the thread shows of it is cleared. */
const isAccessLost = (failure: ApiFailure): boolean => failure.code === 'NOT_FOUND' || (failure.code === 'ACCESS_DENIED' && !isAssistantOff(failure));

export interface AssistantModel {
  readonly state: AssistantSessionState;
  readonly sourceId: string | null;
  readonly title: string;
  readonly limit: number | undefined;
  readonly words: number;
  readonly tooLong: boolean;
  readonly canSend: boolean;
  readonly canCancel: boolean;
  readonly sourceChanged: boolean;
  readonly canAdd: boolean;
  readonly viewTooLarge: boolean;
  /** Where the focus is to go and when: the tick makes the same target move it again. */
  readonly focus: { readonly target: 'input' | number; readonly tick: number };
  setInput(text: string): void;
  send(): void;
  /** Sends a text that is not the composer's (a suggestion) under the same rules; what the person has typed stays in the composer. */
  sendText(text: string): void;
  cancel(): void;
  retry(turnId: number): void;
  continueRun(turnId: number): void;
  askAgain(turnId: number): void;
  addToGraph(turnId: number): void;
  cancelClarification(turnId: number): void;
  pickCandidate(turnId: number, index: number): void;
  /** Confirm or skip the heavy step a turn waits on. */
  decide(turnId: number, decision: 'confirm' | 'skip'): void;
  /** Cancel the turn that waits: the confirmation is dropped and nothing is read. */
  cancelWaiting(turnId: number): void;
  pressFollowUp(turnId: number, index: number): void;
  /** The turn whose follow-ups are shown: the last one that was answered. */
  readonly followUpsTurn: number | undefined;
  /** A turn is out, so a follow-up cannot be pressed. */
  readonly busy: boolean;
  /** Stops sending the attached summary with messages; what the thread shows of it stays. */
  removeSummary(): void;
}

/** A failure of a pick leaves the clarification on screen with the failure beside it, so the analyst can pick again; any other failure is the turn's own card. */
function afterFailure(outcome: Outcome, retry: Retry): Outcome {
  if (retry.kind !== 'choice' || outcome.kind !== 'failed' || outcome.failure.kind === 'choice-invalid') return outcome;
  return { kind: 'clarification', question: retry.question, candidates: retry.candidates, failed: { failure: outcome.failure, index: retry.index } };
}

/** What a request that waits for a decision sent: its message and the keys of its view, which the decision sends again as they were. */
const sentOf = (request: AssistantTurnRequest): { readonly message: string; readonly viewElementKeys: readonly string[] } => ({ message: 'message' in request ? request.message : '', viewElementKeys: request.viewElementKeys });

function outcomeOf(answer: AssistantTurnAnswer, retry: Retry, request: AssistantTurnRequest, now: number, entriesOf: (answer: ViewAnswer) => readonly CitationEntry[]): Outcome | { readonly tooLong: { readonly words: number; readonly limit: number } } {
  switch (answer.status) {
    case 'answered':
      if (answer.route === 'refuse') {
        // the overview is drawn as an answer from the view is, so it is given the shape of one
        const overview: ViewAnswer | undefined = answer.overview === undefined ? undefined : overviewAsAnswer(answer.overview);
        return { kind: 'refuse', cause: answer.cause, sentence: answer.sentence, ...(overview === undefined ? {} : { overview, entries: entriesOf(overview) }) };
      }
      if ('blocks' in answer) return { kind: 'view-answer', answer, entries: entriesOf(answer), ...('followUps' in answer && answer.followUps !== undefined ? { followUps: answer.followUps } : {}) };
      if (!isAskAnswer(answer.answer)) return { kind: 'ask-refused', refused: answer.answer.refused, reads: answer.reads };
      return answer.answer.answered.continueToken === undefined ? { kind: 'answered', answer: answer.answer.answered, added: undefined, reads: answer.reads, stoppedAt: answer.stoppedAt, coverage: answer.coverage, followUps: answer.followUps ?? [] } : { kind: 'heavy', answer: answer.answer.answered, token: answer.answer.answered.continueToken };
    case 'not-answered':
      return { kind: 'not-answered', sentence: answer.sentence };
    case 'no-description':
      return { kind: 'no-description', sentence: answer.sentence };
    case 'meaning':
      return { kind: 'meaning', described: answer.described, sentence: answer.noDescription?.sentence };
    case 'unavailable':
      return { kind: 'failed', failure: { kind: 'unavailable', why: answer.kind, readStarted: answer.readStarted, retryAfterSeconds: answer.retryAfterSeconds, until: answer.retryAfterSeconds === undefined ? undefined : now + answer.retryAfterSeconds * MILLISECONDS_A_SECOND }, retry };
    case 'too-large':
      return { kind: 'failed', failure: { kind: 'too-large', sentence: answer.sentence }, retry };
    case 'limit':
      return { kind: 'limit', limit: answer.limit, sentence: answer.sentence, reads: answer.reads };
    case 'too-long':
      return { tooLong: { words: answer.words, limit: answer.limit } };
    case 'continue-invalid':
      return { kind: 'failed', failure: { kind: 'continue-invalid' }, retry };
    case 'clarification':
      return { kind: 'clarification', question: answer.question, candidates: answer.candidates };
    case 'choice-invalid':
      return { kind: 'failed', failure: { kind: retry.kind === 'chip' ? 'follow-up-invalid' : 'choice-invalid' }, retry };
    case 'summary-invalid':
      return { kind: 'failed', failure: { kind: 'summary-invalid', sentence: answer.sentence }, retry };
    case 'confirmation-invalid':
      return { kind: 'failed', failure: { kind: 'confirmation-invalid', sentence: answer.sentence }, retry };
    case 'cancelled':
      return { kind: 'cancelled' };
    case 'confirmation':
      return { kind: 'waiting', waiting: { pendingId: answer.pendingId, plan: answer.plan, step: answer.step, reads: answer.reads, ...sentOf(request) } };
    default: {
      const unreachable: never = answer;
      return unreachable;
    }
  }
}

export function useAssistant(): AssistantModel {
  const client = useApiClient();
  const state = useClientState();
  const session = useAssistantSession();
  const judged = useChatUse();
  const { store, open, clear, requests, known } = session;
  const view = useStoreSelector(store, (held) => held);
  const mask = useSessionMask();
  const graph = useVisibleGraph();
  const limit = useAssistantWordLimitWhenProvided();
  const sourceId = useStoreSelector(state.investigation, (investigation) => investigation.sourceId);
  const investigationId = useStoreSelector(state.investigation, (investigation) => investigation.id);
  const principalId = usePrincipalIdWhenProvided();
  const profile = useProfileWhenProvided();
  const title = useShownTitle(state) ?? '';
  const sourceChanged = useStoreSelector(state.investigation, (investigation) => isSourceChanged(investigation.record?.sourceState));
  const expansions = useExpandStoreWhenProvided();
  const [focus, setFocusState] = useState<AssistantModel['focus']>({ target: 'input', tick: 0 });
  const setFocus = useCallback((target: AssistantModel['focus']['target']): void => setFocusState((held) => ({ target, tick: held.tick + 1 })), []);
  const keys = useMemo(() => [...drawnKeys(graph)], [graph]);
  const keysRef = useRef(keys);
  keysRef.current = keys;

  const patch = useCallback((next: Partial<AssistantSessionState>): void => store.setState({ ...store.getState(), ...next }), [store]);
  /** Puts a message back in the composer, never over text the person has typed since. */
  const restoreInput = useCallback((text: string): void => {
    if (store.getState().input.trim() === '') store.setState({ ...store.getState(), input: text });
  }, [store]);

  // the person is kept with the thread, so a thread of another person is cleared when the panel is next opened
  useLayoutEffect(() => {
    if (principalId === undefined) return;
    const held = store.getState();
    if (held.principalId === principalId) return;
    if (held.principalId === null && held.turns.length === 0) patch({ principalId });
    else clear({ principalId });
  }, [clear, patch, principalId, store]);
  const setOutcome = useCallback(
    (turnId: number, outcome: Outcome): void => store.setState({ ...store.getState(), turns: store.getState().turns.map((turn) => (turn.id === turnId ? { ...turn, outcome } : turn)) }),
    [store],
  );

  /** The screenings the turn's answer points to, replacing what an earlier answer of the same turn pointed to (a confirmed turn ends with the screenings of both its parts). */
  const setScreenings = useCallback(
    (turnId: number, screenings: readonly ScreeningNote[] | undefined): void =>
      store.setState({
        ...store.getState(),
        turns: store.getState().turns.map((turn) => {
          if (turn.id !== turnId) return turn;
          const { screenings: _earlier, ...rest } = turn;
          return screenings === undefined ? rest : { ...rest, screenings };
        }),
      }),
    [store],
  );

  const rereadAi = useRereadAiWhenProvided();

  /** Sends a request for a turn that is already in the thread as pending, and settles the turn with its answer; an answer of an earlier epoch is dropped. */
  const settle = useCallback(
    (turnId: number, request: AssistantTurnRequest, retry: Retry, before: readonly Turn[]): void => {
      if (sourceId === null) return;
      const epoch = store.getState().epoch;
      const controller = new AbortController();
      open.add(controller);
      requests.set(turnId, controller);
      const sentId = crypto.randomUUID();
      store.setState({ ...store.getState(), turns: store.getState().turns.map((turn) => (turn.id === turnId ? { ...turn, turnIds: [...(turn.turnIds ?? []), sentId] } : turn)) });
      // each step the server reports is added to the pending turn, which shows the finished reads and the one in progress; a step that arrives after the turn has settled is dropped, as is one of a source that allows something else by now
      let shownOf: ShownStep = () => undefined;
      const onStep = (step: TurnStep): void => {
        if (controller.signal.aborted || store.getState().epoch !== epoch) return;
        const shown = shownOf(step);
        const turn = store.getState().turns.find((held) => held.id === turnId);
        if (shown !== undefined && turn?.outcome.kind === 'pending') setOutcome(turnId, { ...turn.outcome, steps: [...(turn.outcome.steps ?? []), shown] });
      };
      // the count the server read for this turn: a turn that began before a clearing this session has heard of is not shown, and the others note it
      const onEpoch = (header: number): void => {
        if (controller.signal.aborted || store.getState().epoch !== epoch) return;
        if (known.seen !== undefined && header < known.seen) {
          controller.abort();
          store.setState({ ...store.getState(), turns: store.getState().turns.filter((turn) => turn.id !== turnId) });
          return;
        }
        known.seen = Math.max(known.seen ?? header, header);
        store.setState({ ...store.getState(), turns: store.getState().turns.map((turn) => (turn.id === turnId ? { ...turn, threadEpoch: header, unverified: undefined } : turn)) });
      };
      const post = (): void => void client.assistantTurn({ ...request, turnId: sentId }, controller.signal, onStep, onEpoch).then((result: ApiResult<AssistantTurnAnswer>) => {
        open.delete(controller);
        if (requests.get(turnId) === controller) requests.delete(turnId);
        if (controller.signal.aborted || store.getState().epoch !== epoch) return;
        // a turn kept through a reconciliation with no count told for it is not shown as an answer: nothing says it is newer than the clearing
        if (store.getState().turns.find((turn) => turn.id === turnId)?.unverified === true) {
          store.setState({ ...store.getState(), turns: store.getState().turns.filter((turn) => turn.id !== turnId) });
          return;
        }
        if (!result.ok) {
          if (result.failure.code === 'ABORTED') {
            // nothing was sent: the guard that holds reads while the source has changed ended the request
            store.setState({ ...store.getState(), turns: store.getState().turns.filter((turn) => turn.id !== turnId) });
            if (retry.kind === 'message') restoreInput(retry.text);
            return;
          }
          if (isAssistantOff(result.failure)) rereadAi('assistant');
          if (isAccessLost(result.failure)) {
            clear({ notice: { kind: 'access-lost' } });
            return;
          }
          const wait = askFailureWords(result.failure, sourceId).waitMs;
          const failure: Failure = { kind: 'request', failure: result.failure, until: wait === undefined ? undefined : Date.now() + wait };
          setOutcome(turnId, afterFailure({ kind: 'failed', failure, retry }, retry));
          if (retry.kind === 'message') restoreInput(retry.text);
          setFocus(turnId);
          return;
        }
        // an answer made under other access than the record says now stores nothing
        if (!session.admit(result.value)) {
          store.setState({ ...store.getState(), turns: store.getState().turns.filter((turn) => turn.id !== turnId) });
          if (retry.kind === 'message') restoreInput(retry.text);
          setFocus('input');
          return;
        }
        const outcome = outcomeOf(result.value, retry, request, Date.now(), (answer) => citationEntries({ sentences: answer.blocks.flatMap((block) => (block.kind === 'sentences' ? block.sentences.map(({ cites }) => ({ cites })) : block.kind === 'list' ? block.items.map(({ cites }) => ({ cites })) : block.table.rows.map(({ cites }) => ({ cites })))), citations: answer.citations.flatMap((citation) => (citation.kind === 'description' || citation.kind === 'read' ? [] : [citation])) }, state.visibleGraph(), (type) => profile?.entityTypes.find((entry) => entry.type === type)?.displayName ?? type));
        if ('tooLong' in outcome) {
          store.setState({ ...store.getState(), turns: store.getState().turns.filter((turn) => turn.id !== turnId), notice: { kind: 'too-long', ...outcome.tooLong } });
          if (retry.kind === 'message') restoreInput(retry.text);
          setFocus('input');
          return;
        }
        setOutcome(turnId, afterFailure(outcome, retry));
        setScreenings(turnId, 'screenings' in result.value ? result.value.screenings : undefined);
        // a summary the server refused is not attached again: the chip goes and the block says so
        const held = store.getState().summary;
        if (outcome.kind === 'failed' && outcome.failure.kind === 'summary-invalid' && held !== undefined) patch({ summary: { ...held, status: 'invalid' } });
        if (outcome.kind === 'failed' && retry.kind === 'message') restoreInput(retry.text);
        setFocus(turnId);
      });
      const leave = (): void => {
        shownOf = stepsOf(state, sourceId);
        post();
      };
      // what the chat holds goes back only once it has been judged: refused, the chat is as it was and the words are in the field again
      if (!sendsHeld(request) || !heldAccessOf(state).watched()) leave();
      else
        void mayReturn(state, client, session).then((may) => {
          if (controller.signal.aborted || store.getState().epoch !== epoch) return;
          // a summary taken off while the message waited does not go with it: the words are back in the field, to be sent again
          const attached = store.getState().summary;
          const token = 'summaryToken' in request ? request.summaryToken : undefined;
          if (may === 'yes' && (token === undefined || (attached?.status === 'attached' && attached.token === token))) return leave();
          open.delete(controller);
          requests.delete(turnId);
          // only what this send did is taken back: a turn the chat has dropped since the press stays dropped
          const turns = store.getState().turns.flatMap((turn) => {
            const was = before.find((held) => held.id === turn.id);
            if (turn.id === turnId) return was === undefined ? [] : [was];
            return [was?.outcome.kind === 'waiting' && turn.outcome.kind === 'waiting-closed' ? was : turn];
          });
          store.setState({ ...store.getState(), turns });
          if (retry.kind === 'message') restoreInput(retry.text);
          setFocus('input');
        });
    },
    [rereadAi, clear, client, known, open, patch, profile, requests, restoreInput, session, setFocus, setOutcome, setScreenings, sourceId, state, store],
  );

  const base = useCallback((): Pick<AssistantTurnRequest, 'sourceId' | 'investigationId' | 'viewElementKeys' | 'mask'> | undefined => {
    if (sourceId === null || investigationId === null) return undefined;
    return { sourceId, investigationId, viewElementKeys: keysRef.current, ...(mask ? { mask: true as const } : {}) };
  }, [investigationId, mask, sourceId]);

  /** A message sent while a confirmation waits drops it on the server: the card of any turn but the one that is being sent loses its buttons. */
  const closeWaiting = useCallback(
    (except: number): void => {
      const held = store.getState();
      if (!held.turns.some((turn) => turn.id !== except && turn.outcome.kind === 'waiting')) return;
      store.setState({ ...held, turns: held.turns.map((turn) => (turn.id !== except && turn.outcome.kind === 'waiting' ? { ...turn, outcome: { kind: 'waiting-closed' as const, reads: turn.outcome.waiting.reads } } : turn)) });
    },
    [store],
  );

  const submit = useCallback(
    (text: string, reuse: number | undefined): void => {
      const common = base();
      const held = store.getState();
      if (common === undefined || sourceChanged || held.turns.some((turn) => turn.outcome.kind === 'pending')) return;
      const words = countWords(text);
      if (words === 0) return;
      if (limit !== undefined && words > limit) {
        patch({ notice: { kind: 'too-long', words, limit } });
        return;
      }
      if (keysRef.current.length > ASSISTANT_VIEW_KEYS_MAX) {
        patch({ notice: { kind: 'view-too-large' } });
        return;
      }
      const retry: Retry = { kind: 'message', text };
      const before = held.turns;
      let id = reuse;
      if (id === undefined) {
        id = held.nextId;
        store.setState({ ...held, nextId: held.nextId + 1, input: '', notice: undefined, turns: [...held.turns, { id, message: text, outcome: { kind: 'pending', call: 'message' } }] });
      } else setOutcome(id, { kind: 'pending', call: 'message' });
      closeWaiting(id);
      const attached = held.summary?.status === 'attached' ? held.summary.token : undefined;
      // the elements selected on the canvas that are drawn, in the order of the view's keys
      const selected = state.presentation.view.getState().selection;
      const selectionKeys = keysRef.current.filter((key) => selected.has(key));
      settle(id, { ...common, message: text, ...(attached === undefined ? {} : { summaryToken: attached }), ...(selectionKeys.length === 0 ? {} : { selectionKeys }) }, retry, before);
    },
    [base, closeWaiting, limit, patch, setOutcome, settle, sourceChanged, state, store],
  );

  const turnOf = (turnId: number) => store.getState().turns.find((turn) => turn.id === turnId);

  const continueFrom = useCallback(
    (turnId: number, heavy: Answered, token: string): void => {
      const common = base();
      if (common === undefined || sourceChanged || keysRef.current.length > ASSISTANT_VIEW_KEYS_MAX || store.getState().turns.some((turn) => turn.outcome.kind === 'pending')) return;
      const before = store.getState().turns;
      setOutcome(turnId, { kind: 'pending', call: 'continue', heavy, token });
      settle(turnId, { ...common, continue: { intent: heavy.intent, entities: heavy.entities, continueToken: token } }, { kind: 'continue', intent: heavy.intent, entities: heavy.entities, token, heavy }, before);
    },
    [base, setOutcome, settle, sourceChanged, store],
  );

  const pickFrom = useCallback(
    (turnId: number, index: number): void => {
      const common = base();
      const turn = store.getState().turns.find((held) => held.id === turnId);
      if (turn?.outcome.kind !== 'clarification' || common === undefined || sourceChanged || keysRef.current.length > ASSISTANT_VIEW_KEYS_MAX || store.getState().turns.some((held) => held.outcome.kind === 'pending')) return;
      const candidate = turn.outcome.candidates[index];
      if (candidate === undefined) return;
      const { question, candidates } = turn.outcome;
      const before = store.getState().turns;
      setOutcome(turnId, { kind: 'pending', call: 'choice', question, candidates });
      settle(turnId, { ...common, choice: candidate.choice }, { kind: 'choice', question, candidates, index }, before);
    },
    [base, setOutcome, settle, sourceChanged, store],
  );

  /** Runs a follow-up: a new turn whose message is the follow-up's label, sent as the choice the server sealed, or the same turn again when it failed. */
  const pressFrom = useCallback(
    (reuse: number | undefined, followUp: FollowUp): void => {
      const common = base();
      const held = store.getState();
      if (common === undefined || sourceChanged || keysRef.current.length > ASSISTANT_VIEW_KEYS_MAX || held.turns.some((turn) => turn.outcome.kind === 'pending')) return;
      const before = held.turns;
      let id = reuse;
      if (id === undefined) {
        id = held.nextId;
        store.setState({ ...held, nextId: held.nextId + 1, notice: undefined, turns: [...held.turns, { id, message: followUpLabel(followUp), chip: true, outcome: { kind: 'pending', call: 'message' } }] });
      } else setOutcome(id, { kind: 'pending', call: 'message' });
      closeWaiting(id);
      settle(id, { ...common, choice: followUp.choice }, { kind: 'chip', followUp }, before);
    },
    [base, closeWaiting, setOutcome, settle, sourceChanged, store],
  );

  /** The decision of the analyst on the card that waits: the plan, the message and the view of that turn, sent as they were, never the view of now. */
  const decideFrom = useCallback(
    (turnId: number, waiting: Waiting, decision: 'confirm' | 'skip'): void => {
      const common = base();
      if (common === undefined || sourceChanged || store.getState().turns.some((turn) => turn.outcome.kind === 'pending')) return;
      const before = store.getState().turns;
      setOutcome(turnId, { kind: 'pending', call: 'decide', waiting, decision });
      settle(turnId, { sourceId: common.sourceId, investigationId: common.investigationId, ...(common.mask === undefined ? {} : { mask: common.mask }), viewElementKeys: [...waiting.viewElementKeys], message: waiting.message, confirmation: { pendingId: waiting.pendingId, plan: waiting.plan, decision } }, { kind: 'decision', waiting, decision }, before);
    },
    [base, setOutcome, settle, sourceChanged, store],
  );

  const cancel = (): void => {
    const turn = store.getState().turns.find((held) => held.outcome.kind === 'pending');
    const controller = turn === undefined ? undefined : requests.get(turn.id);
    if (turn === undefined || controller === undefined) return;
    controller.abort();
    open.delete(controller);
    requests.delete(turn.id);
    if (turn.outcome.kind === 'pending' && turn.outcome.call === 'continue') {
      setOutcome(turn.id, { kind: 'heavy', answer: turn.outcome.heavy, token: turn.outcome.token });
      setFocus(turn.id);
      return;
    }
    if (turn.outcome.kind === 'pending' && turn.outcome.call === 'decide') {
      // the request was given up: the confirmation was claimed, so nothing more runs, and the turn is cancelled
      setOutcome(turn.id, { kind: 'cancelled' });
      setFocus('input');
      return;
    }
    if (turn.outcome.kind === 'pending' && turn.outcome.call === 'choice') {
      setOutcome(turn.id, { kind: 'clarification', question: turn.outcome.question, candidates: turn.outcome.candidates });
      setFocus(turn.id);
      return;
    }
    setOutcome(turn.id, { kind: 'cancelled' });
    if (turn.chip !== true) restoreInput(turn.message);
    setFocus('input');
  };
  // a turn that is out when the assistant is switched off is given up, so no answer of it is shown
  useWhenAiTurnsOff('assistant', cancel);

  const words = countWords(view.input);
  const tooLong = limit !== undefined && words > limit;
  return {
    state: view,
    sourceId,
    title,
    limit,
    words,
    tooLong,
    sourceChanged,
    canSend: limit !== undefined && sourceId !== null && investigationId !== null && !sourceChanged && keys.length <= ASSISTANT_VIEW_KEYS_MAX && !view.turns.some((turn) => turn.outcome.kind === 'pending') && words > 0 && !tooLong,
    canCancel: view.turns.some((turn) => turn.outcome.kind === 'pending'),
    busy: view.turns.some((turn) => turn.outcome.kind === 'pending'),
    followUpsTurn: [...view.turns].reverse().find((turn) => turn.outcome.kind === 'answered' || (turn.outcome.kind === 'view-answer' && turn.outcome.followUps !== undefined))?.id,
    canAdd: principalId !== undefined && !sourceChanged,
    focus,
    setInput: (text) => patch({ input: text, notice: view.notice?.kind === 'too-long' ? undefined : view.notice }),
    viewTooLarge: keys.length > ASSISTANT_VIEW_KEYS_MAX,
    send: () => submit(store.getState().input, undefined),
    sendText: (text) => {
      const typed = store.getState().input;
      submit(text, undefined);
      restoreInput(typed);
    },
    cancel,
    retry: (turnId) => {
      const turn = turnOf(turnId);
      if (turn?.outcome.kind === 'clarification' && turn.outcome.failed !== undefined) {
        pickFrom(turnId, turn.outcome.failed.index);
        return;
      }
      if (turn?.outcome.kind !== 'failed') return;
      const { retry } = turn.outcome;
      if (retry.kind === 'continue') continueFrom(turnId, retry.heavy, retry.token);
      else if (retry.kind === 'message') submit(retry.text, turnId);
      else if (retry.kind === 'chip') pressFrom(turnId, retry.followUp);
      else if (retry.kind === 'decision') decideFrom(turnId, retry.waiting, retry.decision);
    },
    continueRun: (turnId) => {
      const turn = turnOf(turnId);
      if (turn?.outcome.kind === 'heavy') continueFrom(turnId, turn.outcome.answer, turn.outcome.token);
    },
    askAgain: (turnId) => {
      const turn = turnOf(turnId);
      if (turn !== undefined) submit(turn.message, turnId);
    },
    pickCandidate: pickFrom,
    decide: (turnId, decision) => {
      const turn = turnOf(turnId);
      if (turn?.outcome.kind === 'waiting') decideFrom(turnId, turn.outcome.waiting, decision);
    },
    cancelWaiting: (turnId) => {
      const turn = turnOf(turnId);
      const common = base();
      if (turn?.outcome.kind !== 'waiting' || common === undefined) return;
      const { waiting } = turn.outcome;
      // a cancel that does not arrive leaves the turn cancelled here; the confirmation expires, and nothing is read without a decision
      const request: AssistantTurnRequest = { sourceId: common.sourceId, investigationId: common.investigationId, ...(common.mask === undefined ? {} : { mask: common.mask }), viewElementKeys: [...waiting.viewElementKeys], message: waiting.message, confirmation: { pendingId: waiting.pendingId, plan: waiting.plan, decision: 'cancel' }, turnId: crypto.randomUUID() };
      const send = (): void => void client.assistantTurn(request, new AbortController().signal).then(() => undefined);
      // the plan goes back only as a decision does; refused, the confirmation is left to expire
      if (!heldAccessOf(state).watched()) send();
      else void mayReturn(state, client, session).then((may) => (may === 'yes' ? send() : undefined));
      setOutcome(turnId, { kind: 'cancelled' });
      restoreInput(turn.message);
      setFocus('input');
    },
    pressFollowUp: (turnId, index) => {
      const turn = turnOf(turnId);
      const followUp = turn?.outcome.kind === 'answered' ? turn.outcome.followUps[index] : turn?.outcome.kind === 'view-answer' ? turn.outcome.followUps?.[index] : undefined;
      if (followUp !== undefined) pressFrom(undefined, followUp);
    },
    removeSummary: () => {
      const held = store.getState().summary;
      if (held === undefined || held.status !== 'attached') return;
      patch({ summary: { ...held, status: 'removed' } });
      setFocus('input');
    },
    cancelClarification: (turnId) => {
      const turn = turnOf(turnId);
      if (turn?.outcome.kind !== 'clarification') return;
      setOutcome(turnId, { kind: 'cancelled' });
      restoreInput(turn.message);
      setFocus('input');
    },
    addToGraph: (turnId) => {
      const turn = turnOf(turnId);
      if (turn?.outcome.kind !== 'answered' || turn.outcome.added !== undefined || sourceId === null || principalId === undefined || sourceChanged) return;
      const addable = addableOf(turn.outcome.answer.result);
      if (addable === undefined) return;
      judged(addable, () => {
        // judged a moment after the press: the turn has to be the one pressed, and not yet added
        const now = turnOf(turnId);
        if (now?.outcome.kind !== 'answered' || now.outcome !== turn.outcome) return;
        setOutcome(turnId, { ...now.outcome, added: addResultToGraph(state, addable, { sourceId, principalId, mask, expansions }) });
      });
    },
  };
}

/** The overview beside a refusal is drawn as an answer from the view is, so it is given the shape of one: one sentences block. */
function overviewAsAnswer(overview: NonNullable<Extract<AssistantTurnAnswer, { status: 'answered'; route: 'refuse' }>['overview']>): ViewAnswer {
  const { sentences, ...rest } = overview;
  return { status: 'answered', route: 'view', blocks: [{ kind: 'sentences', sentences }], ...rest, calls: 1 };
}
