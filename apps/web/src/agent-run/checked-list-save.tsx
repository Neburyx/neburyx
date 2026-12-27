import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { readSavedListHead } from '../access/kept-reads.js';
import type { AgentCheckedListResponse } from '@neburyx/contracts';
import { isServerFailure, type ApiClient, type ApiFailure } from '../api/client.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { savedListPresenceOf } from '../investigations/saved-list-presence.js';
import { AGENT_COPY } from './copy.js';
import { CHECKED_LIST_COPY, SAVE_COPY, savedChipText } from './checked-list-copy.js';

export type SaveClient = Pick<ApiClient, 'saveCheckedList' | 'getSavedCheckedList'>;

/** What the one press of Save came to; nothing is shown as saved but a time the server answered. */
type Outcome =
  | { readonly kind: 'idle' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved'; readonly savedAt: string }
  | { readonly kind: 'not-saved' }
  | { readonly kind: 'stale' }
  | { readonly kind: 'record-ended' }
  | { readonly kind: 'closed' };

/** The caller's saved list of the investigation, as the read route answers it: this run's (with its time), another run's, none, or not known. */
type Earlier = { readonly kind: 'unknown' } | { readonly kind: 'none' } | { readonly kind: 'another' } | { readonly kind: 'this-run'; readonly savedAt: string };

/** A list read from the audit of a run that had a result: its record has ended, so it is its own sentence, not one that was never saveable. */
const recordEndedOf = (list: AgentCheckedListResponse): boolean =>
  list.source === 'audit' && (list.runState === 'finished' || list.runState === 'found-nothing' || (list.runState === 'limit-reached' && list.items.some((item) => item.state === 'completed')));

const detailsOf = (failure: ApiFailure): { readonly reason?: string; readonly savedAt?: string } | undefined => ('details' in failure ? failure.details : undefined);

/** An earlier save of the same run is shown as saved, with its time; a changed dependency says nothing of which; an ended record is its own sentence; anything the server did not answer, or answered as a failure, is not saved. */
function outcomeOfFailure(failure: ApiFailure): Outcome {
  if (!isServerFailure(failure)) return { kind: 'not-saved' };
  if (failure.code === 'NOT_FOUND') return { kind: 'record-ended' };
  const details = detailsOf(failure);
  if (failure.code !== 'CONFLICT') return { kind: 'not-saved' };
  if (details?.reason === 'already-saved' && details.savedAt !== undefined) return { kind: 'saved', savedAt: details.savedAt };
  if (details?.reason === 'record-no-longer-valid' || details?.reason === 'source-changed') return { kind: 'stale' };
  if (details?.reason === 'investigation-read-only') return { kind: 'closed' };
  return { kind: 'not-saved' };
}

/** Reads the caller's saved list of the investigation once, to say that a save replaces it, or that this run's list is saved already; a failed read claims nothing. */
function useEarlier(client: SaveClient, investigationId: string, runId: string, mask: boolean, enabled: boolean): Earlier {
  const presence = savedListPresenceOf(useClientState());
  const held = useStoreSelector(presence.held, (known) => known.has(investigationId));
  const told = useStoreSelector(presence.told, (known) => known.has(investigationId));
  const knownNone = told && !held;
  const [earlier, setEarlier] = useState<Earlier>({ kind: 'unknown' });
  useEffect(() => {
    setEarlier({ kind: 'unknown' });
    if (!enabled) return undefined;
    // a 404 from the read logs an error in the browser, so a read the presence already answers is not made
    if (knownNone) {
      setEarlier({ kind: 'none' });
      return undefined;
    }
    const controller = new AbortController();
    void readSavedListHead(client, investigationId, mask, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setEarlier(result.runId === runId ? { kind: 'this-run', savedAt: result.savedAt } : { kind: 'another' });
      else if (isServerFailure(result.failure) && result.failure.code === 'NOT_FOUND') setEarlier({ kind: 'none' });
    });
    return () => controller.abort();
  }, [knownNone, client, investigationId, runId, mask, enabled]);
  return earlier;
}

/** The saved state: the chip with the saved time, that the list is kept with the investigation and follows its permissions and retention. */
export function SavedFooter({ savedAt, now, focusRef }: { readonly savedAt: string; readonly now: Date; readonly focusRef?: RefObject<HTMLDivElement | null> }) {
  return (
    <div className="checked-list-save checked-list-saved" ref={focusRef} tabIndex={-1}>
      <p className="checked-list-save-row">
        <span className="checked-list-chip checked-list-chip-completed">{savedChipText(savedAt, now)}</span>
        <span className="checked-list-save-lead">{SAVE_COPY.kept}</span>
      </p>
      <p>{SAVE_COPY.follows}</p>
    </div>
  );
}

/** The foot of a shown checked list: the fixed line first, then one Save button that only a press sends, and the sentence of every state it can be in. */
export function SaveFoot({
  client,
  investigationId,
  runId,
  mask,
  list,
  now,
}: {
  readonly client: SaveClient;
  readonly investigationId: string;
  readonly runId: string;
  readonly mask: boolean;
  readonly list: AgentCheckedListResponse;
  readonly now: () => Date;
}) {
  const state = useClientState();
  const readOnly = useStoreSelector(state.investigation, (investigation) => investigation.record?.readOnly === true);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const pressing = useRef(false);
  const pressToken = useRef<object | undefined>(undefined);
  const hadFocus = useRef(false);
  const footRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<HTMLDivElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const tipId = useId();
  const saveable = list.source !== 'audit';
  const earlier = useEarlier(client, investigationId, runId, mask, saveable && !readOnly && outcome.kind !== 'saved');

  useEffect(() => {
    setOutcome({ kind: 'idle' });
    pressing.current = false;
    return () => {
      pressToken.current = undefined;
    };
  }, [investigationId, runId]);

  useLayoutEffect(() => {
    if (!hadFocus.current || outcome.kind === 'saving' || outcome.kind === 'idle') return;
    hadFocus.current = false;
    (outcome.kind === 'not-saved' ? retryRef.current : focusRef.current)?.focus();
  }, [outcome]);

  const press = () => {
    if (pressing.current || readOnly || outcome.kind === 'closed') return;
    pressing.current = true;
    hadFocus.current = footRef.current?.contains(document.activeElement) === true;
    setOutcome({ kind: 'saving' });
    const token = {};
    pressToken.current = token;
    void client.saveCheckedList(investigationId, runId).then((result) => {
      if (pressToken.current !== token) return;
      pressing.current = false;
      const next = result.ok ? { kind: 'saved' as const, savedAt: result.value.savedAt } : outcomeOfFailure(result.failure);
      setOutcome(next);
      if (next.kind === 'saved') savedListPresenceOf(state).saved(investigationId);
    });
  };

  const savedAt = outcome.kind === 'saved' ? outcome.savedAt : outcome.kind === 'idle' && earlier.kind === 'this-run' ? earlier.savedAt : undefined;
  const announced = savedAt !== undefined && outcome.kind === 'saved' ? `${savedChipText(savedAt, now())}. ${SAVE_COPY.kept}` : announcementOf(outcome);

  return (
    <div className="checked-list-foot" ref={footRef}>
      <p className="checked-list-fixed">{CHECKED_LIST_COPY.fixedLine}</p>
      <p className="visually-hidden" aria-live="polite">
        {announced}
      </p>
      {savedAt !== undefined ? (
        <SavedFooter savedAt={savedAt} now={now()} focusRef={focusRef} />
      ) : !saveable ? (
        <p className="checked-list-save">{recordEndedOf(list) ? SAVE_COPY.recordEnded : SAVE_COPY.notSaveable}</p>
      ) : outcome.kind === 'stale' || outcome.kind === 'record-ended' ? (
        <div className="checked-list-save" ref={focusRef} tabIndex={-1}>
          <p>{outcome.kind === 'stale' ? SAVE_COPY.stale : SAVE_COPY.recordEnded}</p>
        </div>
      ) : outcome.kind === 'not-saved' ? (
        <div className="checked-list-save">
          <p className="checked-list-save-failed" role="alert">
            {SAVE_COPY.notSaved}
          </p>
          <p>
            <button type="button" className="secondary" ref={retryRef} onClick={press}>
              {AGENT_COPY.tryAgain}
            </button>
          </p>
        </div>
      ) : readOnly || outcome.kind === 'closed' ? (
        <div className="checked-list-save" ref={focusRef} tabIndex={-1}>
          <p className="checked-list-save-row">
            <span className="checked-list-tip-host">
              <button type="button" className="primary" aria-disabled="true" aria-describedby={tipId} onClick={press}>
                {SAVE_COPY.save}
              </button>
              <span id={tipId} role="tooltip" className="checked-list-tip">
                {SAVE_COPY.closedTip}
              </span>
            </span>
          </p>
          <p>{SAVE_COPY.closed}</p>
        </div>
      ) : (
        <div className="checked-list-save">
          <p className="checked-list-save-row">
            <button type="button" className="primary" aria-disabled={outcome.kind === 'saving' ? 'true' : undefined} aria-busy={outcome.kind === 'saving' ? 'true' : undefined} onClick={press}>
              {outcome.kind === 'saving' ? SAVE_COPY.saving : SAVE_COPY.save}
            </button>
            <span className="checked-list-save-lead">{SAVE_COPY.untilSaved}</span>
          </p>
          <p>{SAVE_COPY.whatIsSaved}</p>
          {list.resultKind === 'partial' ? <p>{SAVE_COPY.savedAsPartial}</p> : null}
          {earlier.kind === 'another' ? <p>{SAVE_COPY.replaces}</p> : null}
        </div>
      )}
    </div>
  );
}

/** What is announced once a press answers; nothing while it works or before a press. */
function announcementOf(outcome: Outcome): string {
  switch (outcome.kind) {
    case 'stale':
      return SAVE_COPY.stale;
    case 'record-ended':
      return SAVE_COPY.recordEnded;
    case 'closed':
      return SAVE_COPY.closed;
    case 'idle':
    case 'saving':
    case 'saved':
    case 'not-saved':
      return '';
    default: {
      const unreachable: never = outcome;
      return unreachable;
    }
  }
}
