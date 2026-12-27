import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { OwnedView } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';

interface OwnedViewsState {
  readonly items: readonly OwnedView[] | undefined;
  readonly count: number | undefined;
  readonly nextCursor: string | null;
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly failure: { readonly where: 'first' | 'more'; readonly failure: ApiFailure } | undefined;
  /** The first view of the page last appended, which takes the focus once it is drawn. */
  readonly focusId: string | undefined;
  /** What the last delete came to, until the list is read again. */
  readonly note: string | undefined;
  /** The note belongs to the read that follows it (a view changed or deleted elsewhere), so that read keeps it. */
  readonly keepNote?: boolean;
  /** How many first pages have been answered, so that a count answered again is told from the one held before. */
  readonly answer: number;
  /** The server said the pages were no longer good: nothing read before stands. */
  readonly invalidated?: boolean;
}

type Action =
  | { readonly type: 'first-started' }
  | { readonly type: 'first-answered'; readonly items: readonly OwnedView[]; readonly count: number; readonly nextCursor: string | null }
  | { readonly type: 'invalidated' }
  | { readonly type: 'more-started' }
  | { readonly type: 'more-answered'; readonly items: readonly OwnedView[]; readonly count: number; readonly nextCursor: string | null }
  | { readonly type: 'failed'; readonly where: 'first' | 'more'; readonly failure: ApiFailure }
  | { readonly type: 'remove-row'; readonly id: string; readonly note: string }
  | { readonly type: 'note'; readonly note: string }
  | { readonly type: 'focus-taken' };

const INITIAL: OwnedViewsState = { items: undefined, count: undefined, nextCursor: null, loading: true, loadingMore: false, failure: undefined, focusId: undefined, note: undefined, answer: 0 };

/** `focusId` when the view that left was the last one: the caption of the table takes the focus. */
export const NO_VIEW_LEFT = '';

function reduceViews(state: OwnedViewsState, action: Action): OwnedViewsState {
  switch (action.type) {
    case 'first-started':
      return { ...state, loading: true, loadingMore: false, failure: undefined };
    case 'first-answered':
      return { items: action.items, count: action.count, nextCursor: action.nextCursor, loading: false, loadingMore: false, failure: undefined, focusId: state.invalidated === true ? action.items[0]?.id : undefined, note: state.keepNote === true ? state.note : undefined, answer: state.answer + 1 };
    case 'invalidated':
      return { ...INITIAL, answer: state.answer, invalidated: true };
    case 'more-started':
      return { ...state, loadingMore: true, failure: undefined };
    case 'more-answered':
      return { ...state, items: [...(state.items ?? []), ...action.items], count: action.count, nextCursor: action.nextCursor, loadingMore: false, failure: undefined, focusId: action.items[0]?.id };
    case 'failed':
      return { ...state, loading: false, loadingMore: false, failure: { where: action.where, failure: action.failure } };
    case 'remove-row': {
      const rows = state.items ?? [];
      const at = rows.findIndex((view) => view.id === action.id);
      const neighbour = rows[at + 1] ?? rows[at - 1];
      return { ...state, items: rows.filter((view) => view.id !== action.id), count: state.count === undefined ? undefined : Math.max(0, state.count - 1), focusId: neighbour?.id ?? NO_VIEW_LEFT, note: action.note };
    }
    case 'note':
      return { ...state, note: action.note, keepNote: true };
    case 'focus-taken':
      return { ...state, focusId: undefined };
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

export interface OwnedViews {
  readonly state: OwnedViewsState;
  readonly showMore: () => void;
  readonly retry: () => void;
  readonly focusTaken: () => void;
  /** A view was deleted from here: it leaves the list, the count goes down by one (the next read corrects it) and the note is said. */
  readonly removeRow: (id: string, note: string) => void;
  readonly setNote: (note: string) => void;
}

/** The pages of the caller's named views across their investigations, newest first. */
export function useOwnedViews(client: ApiClient, onInvalidated?: (left: boolean) => void): OwnedViews {
  const [state, dispatch] = useReducer(reduceViews, INITIAL);
  const generation = useRef(0);
  const moreInFlight = useRef(false);
  const latest = useRef(state);
  latest.current = state;

  const loadFirst = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    moreInFlight.current = false;
    dispatch({ type: 'first-started' });
    void boundedRead((signal) => client.listOwnedViews({}, signal)).then((result) => {
      if (generation.current !== mine) return;
      if (result.ok) dispatch({ type: 'first-answered', items: result.value.items, count: result.value.count.value, nextCursor: result.value.nextCursor });
      else dispatch({ type: 'failed', where: 'first', failure: result.failure });
    });
  }, [client]);

  useEffect(() => {
    loadFirst();
    return () => {
      generation.current += 1;
    };
  }, [loadFirst]);

  const showMore = useCallback(() => {
    const held = latest.current;
    if (moreInFlight.current || held.loading || held.loadingMore || held.nextCursor === null) return;
    moreInFlight.current = true;
    const mine = generation.current;
    dispatch({ type: 'more-started' });
    const cursor = held.nextCursor;
    void boundedRead((signal) => client.listOwnedViews({ cursor }, signal)).then((result) => {
      const left = generation.current !== mine;
      // that what may be read has changed holds for the whole page, also once this tab was left
      if (!result.ok && result.failure.code === 'CURSOR_INVALIDATED') onInvalidated?.(left);
      if (left) return;
      moreInFlight.current = false;
      if (result.ok) dispatch({ type: 'more-answered', items: result.value.items, count: result.value.count.value, nextCursor: result.value.nextCursor });
      else if (result.failure.code === 'CURSOR_INVALIDATED') {
        dispatch({ type: 'invalidated' });
        loadFirst();
      }
      else dispatch({ type: 'failed', where: 'more', failure: result.failure });
    });
  }, [client, loadFirst, onInvalidated]);

  return {
    state,
    showMore,
    retry: loadFirst,
    focusTaken: useCallback(() => dispatch({ type: 'focus-taken' }), []),
    removeRow: useCallback((id, note) => dispatch({ type: 'remove-row', id, note }), []),
    setNote: useCallback((note) => dispatch({ type: 'note', note }), []),
  };
}
