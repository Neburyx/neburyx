import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { useAccessMoved } from '../access/use-covered.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { EXPLORE_PATH } from '../shell/navigation.js';
import { usePeopleSignInWhenProvided, useReadMeWhenProvided, useReloadMeWhenProvided, useViewOnlyWhenProvided } from '../shell/shell-data.js';
import { useClientState } from '../state/context.js';
import { droppedOf } from './dropped.js';
import { openById, openOversight } from './open-flow.js';

export type OpenStatus =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly someMissing?: true }
  /** `takesFocus` where the page was showing the investigation when it was lost, so that the person is told where they stand. */
  | { readonly kind: 'not-found'; readonly sourceId?: string; readonly takesFocus?: true }
  | { readonly kind: 'failed'; readonly failure: ApiFailure; readonly sourceId?: string };

/**
 * Opens the investigation of an address into the app-wide client state, as Explore's route does: the one held is shown at once (for a signed-in person, only once the server has answered for it), another is read through the API (so through the gate, with the person's masking switch) and the one on screen stays, identified as its own, until the new one is read. `again` reads it once more after a failure.
 * `heldPath` is where the address goes when the open was given up because another investigation took its place.
 * With `oversight`, the address is of another person's investigation: it is read from the oversight route each time, and nothing held is shown.
 */
export function useOpenInvestigation(client: ApiClient, investigationId: string | undefined, principalId: string | undefined, { heldPath = (shownId) => (shownId === null ? '/' : `${EXPLORE_PATH}/${shownId}`), oversight = false }: { readonly heldPath?: (shownId: string | null) => string; readonly oversight?: boolean } = {}): { readonly status: OpenStatus; readonly again: () => void } {
  const state = useClientState();
  const navigate = useNavigate();
  const sync = draftSyncOf(state, client);
  const [attempt, setAttempt] = useState(0);
  const signedIn = usePeopleSignInWhenProvided();
  const reloadMe = useReloadMeWhenProvided();
  const readMe = useReadMeWhenProvided();
  const [status, setStatus] = useState<OpenStatus>(() => (!signedIn && !oversight && investigationId !== undefined && state.holds(investigationId) ? { kind: 'ready' } : { kind: 'loading' }));
  const loadingNow = useRef(false);
  const droppedShown = useRef<string | undefined>(undefined);
  loadingNow.current = status.kind === 'loading';

  const viewOnly = useViewOnlyWhenProvided();

  // a change of the masking setting while the investigation is being opened opens it again with the new setting; once it is shown, the setting changes the view where it stands
  useEffect(() => state.maskSettings.subscribe(() => loadingNow.current && setAttempt((count) => count + 1)), [state]);

  // the investigation of this address was dropped with a source the person lost: the server is asked again, and its answer is what the page shows
  useEffect(() => {
    const dropped = droppedOf(state);
    return dropped.subscribe(() => {
      if (dropped.getState()?.id !== investigationId) return;
      droppedShown.current = investigationId;
      setAttempt((count) => count + 1);
    });
  }, [state, investigationId]);

  // what was answered under another access than the record names now is asked for again
  const moved = useAccessMoved(state);
  useEffect(() => {
    if (moved && status.kind === 'ready' && state.investigation.getState().id === investigationId) setAttempt((count) => count + 1);
  }, [moved, status.kind]);

  // A layout effect, so that a new address never paints the previous investigation before the page has marked it as loading.
  useLayoutEffect(() => {
    if (investigationId === undefined || principalId === undefined) return undefined;
    // another investigation that is held is shown at once, unless the one on screen has changes to write first: the open then settles them
    const mustSettle = state.investigation.getState().id !== investigationId && sync.needsSettle();
    if (!signedIn && !oversight && !mustSettle && state.resume(investigationId) !== undefined) {
      setStatus({ kind: 'ready' });
      return undefined;
    }
    const controller = new AbortController();
    setStatus({ kind: 'loading' });
    void (oversight ? openOversight : openById)(client, state, investigationId, { principalId, viewOnly, signedIn, ...(signedIn && readMe !== undefined ? { readMe } : {}) }, controller.signal).then(async (outcome) => {
      // why another person's investigation was refused is in the person's record, so it is read before anything is said: a source or a role they no longer have
      if (oversight && outcome.kind === 'failed' && (outcome.failure.code === 'NOT_FOUND' || outcome.failure.code === 'ACCESS_DENIED') && !controller.signal.aborted) await readMe?.();
      if (controller.signal.aborted) return;
      if (outcome.kind === 'held') {
        // the open was given up (another took its place): the address goes back to the investigation that stayed on screen, which is no longer being left
        const shownId = state.investigation.getState().id;
        setStatus({ kind: 'ready' });
        navigate(heldPath(shownId), { replace: true });
        return;
      }
      if (outcome.kind === 'shown') setStatus(outcome.someMissing === true ? { kind: 'ready', someMissing: true } : { kind: 'ready' });
      else {
        const tried = outcome.sourceId === undefined ? {} : { sourceId: outcome.sourceId };
        const lostWhileShown = droppedShown.current === investigationId;
        setStatus(outcome.failure.code === 'NOT_FOUND' ? { kind: 'not-found', ...tried, ...(lostWhileShown ? { takesFocus: true as const } : {}) } : { kind: 'failed', failure: outcome.failure, ...tried });
        // a signed-in person who no longer finds an investigation may have lost a source, which what they may do says
        if (outcome.failure.code === 'NOT_FOUND' && signedIn && !oversight) reloadMe();
      }
    });
    return () => controller.abort();
  }, [client, state, sync, navigate, investigationId, principalId, viewOnly, signedIn, attempt]);

  return { status, again: () => setAttempt((count) => count + 1) };
}
