import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { EvidencePackListItem, EvidencePackStatus } from '@neburyx/contracts';
import { onTagsChanged } from '../access/held-access.js';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { boundedRead } from '../api/read-wait.js';

interface EvidencePacksState {
  /** Whether packs can be used: undefined while the status is read, `failure` when it could not be. */
  readonly status: EvidencePackStatus | undefined;
  readonly statusFailure: ApiFailure | undefined;
  readonly items: readonly EvidencePackListItem[] | undefined;
  /** The count of the first page, kept while later pages are read so that it never goes down. */
  readonly count: { readonly value: number; readonly quality: string } | undefined;
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly failure: { readonly where: 'first' | 'more'; readonly failure: ApiFailure } | undefined;
  /** The first pack of the page last appended, which takes the focus once it is drawn. */
  readonly focusId: string | undefined;
}

type Action =
  | { readonly type: 'status-answered'; readonly status: EvidencePackStatus }
  | { readonly type: 'status-failed'; readonly failure: ApiFailure }
  | { readonly type: 'first-started' }
  | { readonly type: 'dropped' }
  | { readonly type: 'first-answered'; readonly items: readonly EvidencePackListItem[]; readonly count: EvidencePacksState['count']; readonly nextCursor: string | null }
  | { readonly type: 'more-started' }
  | { readonly type: 'more-answered'; readonly items: readonly EvidencePackListItem[]; readonly nextCursor: string | null }
  | { readonly type: 'failed'; readonly where: 'first' | 'more'; readonly failure: ApiFailure }
  | { readonly type: 'mark-changed'; readonly packId: string }
  | { readonly type: 'focus-taken' };

const INITIAL: EvidencePacksState = { status: undefined, statusFailure: undefined, items: undefined, count: undefined, nextCursor: null, loading: false, loadingMore: false, failure: undefined, focusId: undefined };

function reduce(state: EvidencePacksState, action: Action): EvidencePacksState {
  switch (action.type) {
    case 'status-answered':
      return { ...state, status: action.status, statusFailure: undefined };
    case 'status-failed':
      return { ...state, statusFailure: action.failure };
    case 'dropped':
      return { ...INITIAL, status: state.status, statusFailure: state.statusFailure };
    case 'first-started':
      return { ...state, loading: true, loadingMore: false, failure: undefined };
    case 'first-answered':
      return { ...state, items: action.items, count: action.count ?? state.count, nextCursor: action.nextCursor, loading: false, loadingMore: false, failure: undefined, focusId: undefined };
    case 'more-started':
      return { ...state, loadingMore: true, failure: undefined };
    case 'more-answered':
      return { ...state, items: [...(state.items ?? []), ...action.items], nextCursor: action.nextCursor, loadingMore: false, failure: undefined, focusId: action.items[0]?.packId };
    case 'failed':
      return { ...state, loading: false, loadingMore: false, failure: { where: action.where, failure: action.failure } };
    case 'mark-changed':
      return { ...state, items: state.items?.map((item) => (item.packId === action.packId ? { ...item, signature: 'stored-copy-changed' } : item)) };
    case 'focus-taken':
      return { ...state, focusId: undefined };
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

export interface EvidencePacks {
  readonly state: EvidencePacksState;
  readonly showMore: () => void;
  readonly retry: () => void;
  readonly retryStatus: () => void;
  readonly focusTaken: () => void;
  /** A download or a read found the stored copy changed: the row says so without a new read. */
  readonly markChanged: (packId: string) => void;
}

/** Whether packs are available, and, once the tab is shown and they are, the pages of the caller's packs, newest first. */
export function useEvidencePacks(client: ApiClient, shown: boolean): EvidencePacks {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const generation = useRef(0);
  const moreInFlight = useRef(false);
  const requested = useRef(false);
  const latest = useRef(state);
  latest.current = state;

  const loadStatus = useCallback(() => {
    void boundedRead((signal) => client.evidencePackStatus(signal)).then((result) => {
      if (result.ok) dispatch({ type: 'status-answered', status: result.value });
      else dispatch({ type: 'status-failed', failure: result.failure });
    });
  }, [client]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const loadFirst = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    moreInFlight.current = false;
    dispatch({ type: 'first-started' });
    void boundedRead((signal) => client.listEvidencePacks({}, signal)).then((result) => {
      if (generation.current !== mine) return;
      if (result.ok) dispatch({ type: 'first-answered', items: result.value.items, count: result.value.count === undefined ? undefined : { value: result.value.count.value ?? 0, quality: result.value.count.quality }, nextCursor: result.value.nextCursor });
      else dispatch({ type: 'failed', where: 'first', failure: result.failure });
    });
  }, [client]);

  // a change of what a source allows drops the list, its count and the row an open pack is read from, and the list is asked for again
  const clientState = useClientStateWhenProvided();
  useEffect(() => {
    if (clientState === undefined) return undefined;
    return onTagsChanged(clientState, () => {
      if (!requested.current) return;
      dispatch({ type: 'dropped' });
      loadFirst();
    });
  }, [clientState, loadFirst]);

  const available = state.status?.available === true;
  useEffect(() => {
    if (!shown || !available || requested.current) return;
    requested.current = true;
    loadFirst();
  }, [shown, available, loadFirst]);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  const showMore = useCallback(() => {
    const held = latest.current;
    if (moreInFlight.current || held.loading || held.loadingMore || held.nextCursor === null) return;
    moreInFlight.current = true;
    const mine = generation.current;
    dispatch({ type: 'more-started' });
    const cursor = held.nextCursor;
    void boundedRead((signal) => client.listEvidencePacks({ cursor }, signal)).then((result) => {
      if (generation.current !== mine) return;
      moreInFlight.current = false;
      if (result.ok) dispatch({ type: 'more-answered', items: result.value.items, nextCursor: result.value.nextCursor });
      else if (result.failure.code === 'CURSOR_INVALIDATED') loadFirst();
      else dispatch({ type: 'failed', where: 'more', failure: result.failure });
    });
  }, [client, loadFirst]);

  return {
    state,
    showMore,
    retry: loadFirst,
    retryStatus: loadStatus,
    focusTaken: useCallback(() => dispatch({ type: 'focus-taken' }), []),
    markChanged: useCallback((packId) => dispatch({ type: 'mark-changed', packId }), []),
  };
}
