import { useCallback, useEffect, useRef, useState } from 'react';
import { useApiClient } from '../api/client-context.js';
import { heldAccessOf, heldUnderOf, isOutOfDate, tagsKeyOf } from '../access/held-access.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { useClientState, useSessionMask } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { heldKeysOf } from '../api/merge-into-loaded.js';
import { drawnKeys } from '../state/loaded-graph.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { reasonOf as invalidReasonOf } from '../failure-words.js';
import { citationEntries, editedOf, pressOf, settledOf, storableCountOf, summaryRequestOf, type CitationEntry } from './summary-model.js';
import { loadedLine } from '../workspace/scope-text.js';
import { SUMMARY_COPY } from './copy.js';
import { assistantSessionOf } from '../assistant/assistant-session.js';
import { EMPTY_SUMMARY_SESSION, summarySessionAfterMaskChange, useSummarySession, type SummarySessionState } from './summary-session.js';

type FocusTarget = 'title' | 'start' | 'draft' | 'cancel';

export interface SummaryModel {
  readonly state: SummarySessionState;
  readonly sourceId: string | null;
  readonly investigationTitle: string;
  /** The panel was opened for the AI notes alone, so it has made no draft. */
  readonly notesOnly: boolean;
  /** How many times the AI notes were asked for from the workspace. */
  readonly notesRequests: number;
  readonly sourceChanged: boolean;
  readonly focus: { readonly target: FocusTarget | undefined; readonly tick: number };
  readonly note: string;
  /** Starts a draft when the panel holds none and none is being made; a draft cleared by a change of investigation or masking waits for the person to ask. */
  begin(): void;
  generate(): void;
  /** Copies the storable sentences of the unedited draft into the AI notes of the view, with the draft's version held by draft sync. */
  copy(): void;
  cancel(): void;
  discard(): void;
  /** Escape: the first one cancels a draft that is being made, else it closes. */
  escape(): void;
  edit(index: number, text: string): void;
  press(entry: CitationEntry): void;
  close(): void;
  /** Hands the draft to the Assistant as context for this thread and opens it; the summary panel closes as the Assistant opens. */
  /** `leftOut` are the sentences the panel does not show, by position; they are not attached. */
  askAbout(leftOut?: ReadonlySet<number>): void;
}

const newKey = (): string => crypto.randomUUID();

/** The summary panel's whole behaviour: what it asks for, what it shows and the calls behind its buttons. The state is kept outside the panel, so closing it keeps the draft. */
export function useSummary(onClose: () => void): SummaryModel {
  const client = useApiClient();
  const state = useClientState();
  const session = useSummarySession();
  const view = useStoreSelector(session, (held) => held);
  const mask = useSessionMask();
  const investigationId = useStoreSelector(state.investigation, (investigation) => investigation.id);
  const sourceId = useStoreSelector(state.investigation, (investigation) => investigation.sourceId);
  const investigationTitle = useStoreSelector(state.investigation, (investigation) => investigation.record?.title ?? '');
  const notesOnly = useStoreSelector(state.presentation.view, (presentation) => presentation.summaryNotesOnly);
  const notesRequests = useStoreSelector(state.presentation.view, (presentation) => presentation.summaryNotesRequests);
  const sourceChanged = useStoreSelector(state.investigation, (investigation) => isSourceChanged(investigation.record?.sourceState));
  const controller = useRef<AbortController | undefined>(undefined);
  const [focus, setFocusState] = useState<{ readonly target: FocusTarget | undefined; readonly tick: number }>({ target: undefined, tick: 0 });
  const [note, setNote] = useState('');
  const setFocus = useCallback((target: FocusTarget): void => setFocusState((held) => ({ target, tick: held.tick + 1 })), []);
  const patch = useCallback((next: Partial<SummarySessionState>): void => session.setState({ ...session.getState(), ...next }), [session]);

  // a draft that is being made ends with the panel, and nothing of a late answer is shown
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = undefined;
      if (session.getState().attempt.kind === 'generating') session.setState({ ...session.getState(), attempt: { kind: 'idle' } });
    },
    [session],
  );

  // another investigation or another masking clears the draft: what it showed was read for the earlier one
  useEffect(() => {
    const held = session.getState();
    if (held.investigationId === investigationId && held.mask === mask) return;
    controller.current?.abort();
    controller.current = undefined;
    const hadSomething = held.draft !== undefined || held.attempt.kind !== 'idle';
    session.setState(held.investigationId === investigationId ? summarySessionAfterMaskChange(held, mask) : { ...EMPTY_SUMMARY_SESSION, investigationId, mask, attempt: hadSomething && held.investigationId !== null ? { kind: 'outcome', outcome: { kind: 'cleared', reason: 'investigation' } } : { kind: 'idle' } });
    if (hadSomething) setFocus('title');
  }, [investigationId, mask, session, setFocus]);

  const generate = useCallback((): void => {
    const held = session.getState();
    if (held.attempt.kind === 'generating' || investigationId === null || sourceId === null) return;
    if (sourceChanged) {
      patch({ attempt: { kind: 'outcome', outcome: { kind: 'source-changed' } } });
      setFocus('title');
      return;
    }
    controller.current?.abort();
    const open = new AbortController();
    controller.current = open;
    setNote('');
    state.presentation.setSummaryNotesOnly(false);
    patch({ attempt: { kind: 'generating' } });
    setFocus('cancel');
    const request = summaryRequestOf(state.visibleGraph(), investigationId, sourceId, mask);
    void client.summarize(request, newKey(), open.signal).then((result) => {
      if (open.signal.aborted) return;
      controller.current = undefined;
      const settled = settledOf(result);
      const carried = 'draft' in settled ? settled.draft : settled.outcome.kind === 'unsupported' || settled.outcome.kind === 'too-large' ? settled.outcome.response : undefined;
      const made = carried === undefined ? undefined : { sourceId, under: heldUnderOf(carried) };
      if (made !== undefined) {
        // what was made under other access than the record says now stores nothing, and the record is read again; so does what says nothing of the access of a source the record tags, as an answer replayed can
        const access = heldAccessOf(state);
        const standing = access.standing(made);
        const untold = standing === 'unchecked' && made.under === undefined && access.tagsOf(sourceId) !== undefined;
        if (isOutOfDate(standing) || untold) {
          patch({ draft: undefined, made: undefined, attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: isOutOfDate(standing) ? standing : 'unresolved' } } });
          setFocus('title');
          access.reread();
          return;
        }
      }
      // an outcome beside a draft made under other access is not stored under the draft's: the draft stays, and nothing of the outcome
      const beside = session.getState();
      if (made !== undefined && !('draft' in settled) && beside.draft !== undefined && tagsKeyOf(beside.made?.under) !== tagsKeyOf(made.under)) {
        patch({ attempt: { kind: 'outcome', outcome: { kind: 'cleared', reason: 'unresolved' } } });
        setFocus('title');
        heldAccessOf(state).reread();
        return;
      }
      if ('draft' in settled) {
        session.setState({ ...session.getState(), made, draft: { response: settled.draft, entries: citationEntries(settled.draft, state.loadedGraph()), edits: new Map(), viewLine: loadedLine(state.visibleGraph()), arrivedAt: Date.now() }, attempt: { kind: 'idle' }, copy: { kind: 'idle' } });
        setFocus('draft');
        return;
      }
      // a draft on screen keeps the access it was made under
      patch({ attempt: { kind: 'outcome', outcome: settled.outcome }, ...(made !== undefined && session.getState().draft === undefined ? { made } : {}) });
      setFocus('title');
    });
  }, [client, investigationId, mask, patch, session, setFocus, sourceChanged, sourceId, state]);

  const copy = useCallback(async (): Promise<void> => {
    const held = session.getState();
    const { draft } = held;
    if (draft === undefined || investigationId === null || held.copy.kind === 'copying' || editedOf(draft) || storableCountOf(draft.response) === 0) return;
    const token = draft.response.summaryToken;
    patch({ copy: { kind: 'copying' } });
    const current = (): boolean => session.getState().draft?.response.summaryToken === token && session.getState().investigationId === investigationId;
    const sync = draftSyncOf(state, client);
    const outcome = await sync.hold();
    if (outcome.kind !== 'held') {
      if (current()) patch({ copy: outcome.kind === 'conflict' ? { kind: 'conflict' } : { kind: 'failed', failure: undefined } });
      return;
    }
    if (outcome.hold.id !== investigationId || !current()) {
      outcome.hold.release();
      if (current()) patch({ copy: { kind: 'idle' } });
      return;
    }
    const before = sync.stateOf(investigationId);
    const result = await client.copyToNotes(investigationId, { summaryToken: token, version: outcome.hold.version });
    if (!result.ok) {
      if (result.failure.code === 'CONFLICTED_VIEW_VERSION') outcome.hold.conflict();
      else outcome.hold.release();
      if (!current()) return;
      const reason = invalidReasonOf(result.failure);
      patch({ copy: result.failure.code === 'CONFLICTED_VIEW_VERSION' ? { kind: 'conflict' } : result.failure.code === 'ACCESS_DENIED' ? { kind: 'refused' } : reason === 'ai-notes-full' || reason === 'ai-notes-entry-too-large' ? { kind: 'full' } : { kind: 'failed', failure: result.failure } });
      return;
    }
    outcome.hold.release({ version: result.value.version, notes: before?.notes ?? null, basedOnViewId: before?.basedOnViewId ?? null });
    if (!current()) return;
    const record = state.investigation.getState().record;
    if (record !== null) state.describeInvestigation({ ...record, save: result.value.save.state === 'saved' ? { kind: 'saved', at: result.value.save.savedAt } : { kind: 'unsaved' } });
    patch({ copies: session.getState().copies + 1, copy: { kind: 'copied', copied: result.value.copied, notCopied: result.value.notCopied, alreadyCopied: result.value.alreadyCopied } });
  }, [client, investigationId, patch, session, state]);

  const cancel = useCallback((): void => {
    const open = controller.current;
    controller.current = undefined;
    open?.abort();
    if (session.getState().attempt.kind === 'generating') {
      const kept = session.getState().draft !== undefined;
      patch({ attempt: kept ? { kind: 'idle' } : { kind: 'outcome', outcome: { kind: 'cancelled' } } });
      setFocus(kept ? 'draft' : 'title');
    }
  }, [patch, session, setFocus]);

  return {
    state: view,
    sourceId,
    investigationTitle,
    notesOnly,
    notesRequests,
    sourceChanged,
    focus,
    note,
    begin: () => {
      const held = session.getState();
      const cleared = held.attempt.kind === 'outcome' && held.attempt.outcome.kind === 'cleared';
      if (held.draft === undefined && held.attempt.kind !== 'generating' && !cleared && !state.presentation.view.getState().summaryNotesOnly) generate();
    },
    generate,
    copy: () => void copy(),
    cancel,
    discard: () => {
      controller.current?.abort();
      controller.current = undefined;
      patch({ draft: undefined, attempt: { kind: 'idle' }, copy: { kind: 'idle' } });
      setNote('');
      setFocus('start');
    },
    escape: () => (session.getState().attempt.kind === 'generating' ? cancel() : onClose()),
    edit: (index, text) => {
      const held = session.getState().draft;
      if (held === undefined) return;
      patch({ draft: { ...held, edits: new Map(held.edits).set(index, text) } });
    },
    press: (entry) => {
      const outcome = pressOf(entry, drawnKeys(state.visibleGraph()), new Set([...heldKeysOf(state).nodes, ...heldKeysOf(state).edges]), SUMMARY_COPY);
      if (outcome.kind === 'note') {
        setNote(outcome.text);
        return;
      }
      setNote('');
      state.presentation.select([entry.graphKey]);
    },
    close: onClose,
    askAbout: (leftOut) => {
      const draft = session.getState().draft;
      const assistant = assistantSessionOf(state);
      if (draft === undefined || assistant === undefined) return;
      assistant.store.setState({ ...assistant.store.getState(), made: session.getState().made, summary: { token: draft.response.summaryToken, sentences: draft.response.sentences.flatMap((sentence, index) => (leftOut?.has(index) === true ? [] : [sentence.text])), model: draft.response.model, arrivedAt: draft.arrivedAt, status: 'attached' } });
      state.presentation.setAssistantOpen(true);
    },
  };
}

