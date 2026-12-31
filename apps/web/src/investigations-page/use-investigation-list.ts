import { useCallback, useEffect, useReducer, useRef } from 'react';
import { useSavedRows } from '../access/list-held.js';
import type { InvestigationListItem, InvestigationListResponse, OversightListItem, OversightListResponse } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult, InvestigationPageQuery } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';

export interface ListFilters {
  readonly status: 'open' | 'closed' | 'archived';
  /** The deleted investigations that can still be restored, of any status. */
  readonly deleted?: boolean;
  readonly sourceId: string | undefined;
  readonly text: string | undefined;
  /** How many rows a page holds; absent, the server's default. */
  readonly limit?: number;
  /** Everyone's investigations on the granted sources, read-only: an Administrator's list, never shown as their own. */
  readonly oversight?: boolean;
}

export type ListRow = InvestigationListItem | OversightListItem;

export const isOversightRow = (row: ListRow): row is OversightListItem => 'access' in row;

/** The rows of the person's own list, for what only reads that one. */
export const ownRows = (rows: readonly ListRow[]): InvestigationListItem[] => rows.filter((row): row is InvestigationListItem => !isOversightRow(row));

interface ListState {
  /** Which of the two lists this state is of. */
  readonly oversight: boolean;
  /** What is shown: the rows of the pages read, kept while another list is being read or a read fails. */
  readonly items: readonly ListRow[] | undefined;
  readonly matching: number | undefined;
  /** The library's named views, as the first page said; the tab of the saved views shows it. */
  readonly savedViews: number | undefined;
  /** A signed-in person's investigations of every status, deleted ones that can be restored among them, as the first page said. */
  readonly all: number | undefined;
  /** How many first pages have been answered, so that each answer can be told from the one before. */
  readonly answer: number;
  readonly nextCursor: string | null;
  /** How many days a deleted investigation stays restorable, as the server's last answer said. */
  readonly retentionDays: number | undefined;
  /** The first page of the filters is being read. */
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly failure: { readonly where: 'first' | 'more'; readonly failure: ApiFailure } | undefined;
  /** The row whose title link takes the focus once it is drawn: the first of the page last appended, or the neighbour of a row that left. */
  readonly focusId: string | undefined;
  /** What the status line says when a row has left the list, until the list changes again. */
  readonly note: string | undefined;
  /** The rows shown all left while more remain on the server: the first page is read again and its first row takes the focus. */
  readonly refocusFirst: boolean;
}

type Action =
  | { readonly type: 'first-started'; readonly oversight: boolean }
  | { readonly type: 'first-answered'; readonly items: readonly ListRow[]; readonly matching: number; readonly savedViews: number; readonly all: number | undefined; readonly nextCursor: string | null; readonly retentionDays: number | undefined }
  | { readonly type: 'invalidated'; readonly refocus: boolean }
  | { readonly type: 'rows-dropped' }
  | { readonly type: 'more-started' }
  | { readonly type: 'more-answered'; readonly items: readonly ListRow[]; readonly matching: number; readonly nextCursor: string | null }
  | { readonly type: 'failed'; readonly where: 'first' | 'more'; readonly failure: ApiFailure }
  | { readonly type: 'replace-row'; readonly item: InvestigationListItem }
  | { readonly type: 'remove-row'; readonly id: string; readonly note: string }
  | { readonly type: 'focus-taken' };

/** `focusId` when the row that took the focus was the last one: the caption of the table does. */
export const NO_ROW_LEFT = '';

const INITIAL: ListState = { oversight: false, items: undefined, matching: undefined, savedViews: undefined, all: undefined, answer: 0, nextCursor: null, retentionDays: undefined, loading: true, loadingMore: false, failure: undefined, focusId: undefined, note: undefined, refocusFirst: false };

/** Nothing of one list is kept for the other; what describes the person's own work stays. */
const switchedTo = (state: ListState, oversight: boolean): ListState => (state.oversight === oversight ? state : { ...INITIAL, oversight, answer: state.answer, savedViews: state.savedViews, retentionDays: state.retentionDays });

function reduceList(state: ListState, action: Action): ListState {
  switch (action.type) {
    case 'first-started':
      return { ...switchedTo(state, action.oversight), loading: true, loadingMore: false, failure: undefined, note: state.refocusFirst ? state.note : undefined };
    case 'first-answered':
      return { oversight: state.oversight, items: action.items, matching: action.matching, savedViews: action.savedViews, all: action.all, answer: state.answer + 1, nextCursor: action.nextCursor, retentionDays: action.retentionDays, loading: false, loadingMore: false, failure: undefined, focusId: state.refocusFirst ? action.items[0]?.id : undefined, note: state.refocusFirst ? state.note : undefined, refocusFirst: false };
    case 'invalidated':
      // what may be read has changed: nothing read before stands; where the person was in the list, the first row of what comes in its place takes the focus
      return { ...INITIAL, oversight: state.oversight, answer: state.answer, retentionDays: state.retentionDays, refocusFirst: action.refocus };
    case 'rows-dropped':
      return { ...state, items: state.items === undefined ? undefined : [], matching: undefined, nextCursor: null, loadingMore: false, failure: state.failure?.where === 'first' ? state.failure : undefined, focusId: undefined, note: undefined, refocusFirst: false };
    case 'more-started':
      return { ...state, loadingMore: true, failure: undefined };
    case 'more-answered':
      return { ...state, items: [...(state.items ?? []), ...action.items], matching: action.matching, nextCursor: action.nextCursor, loadingMore: false, failure: undefined, focusId: action.items[0]?.id, note: undefined };
    case 'failed':
      // a refusal of oversight leaves nothing of it on the page
      return { ...state, ...(state.oversight && action.failure.code === 'ACCESS_DENIED' ? { items: undefined, matching: undefined, nextCursor: null } : {}), loading: false, loadingMore: false, refocusFirst: false, failure: { where: action.where, failure: action.failure } };
    case 'replace-row':
      return { ...state, items: state.items?.map((item) => (item.id === action.item.id ? action.item : item)) };
    case 'remove-row': {
      const rows = state.items ?? [];
      const at = rows.findIndex((item) => item.id === action.id);
      const neighbour = rows[at + 1] ?? rows[at - 1];
      const left = rows.filter((item) => item.id !== action.id);
      return { ...state, items: left, matching: state.matching === undefined ? undefined : Math.max(0, state.matching - 1), note: action.note, focusId: neighbour?.id ?? NO_ROW_LEFT, refocusFirst: left.length === 0 && state.nextCursor !== null };
    }
    case 'focus-taken':
      return { ...state, focusId: undefined };
    default: {
      const unreachable: never = action;
      return unreachable;
    }
  }
}

const querySoFar = (filters: ListFilters): InvestigationPageQuery => ({ ...(filters.deleted === true ? { deleted: true } : { status: filters.status }), ...(filters.sourceId === undefined ? {} : { sourceId: filters.sourceId }), ...(filters.text === undefined ? {} : { text: filters.text }), ...(filters.limit === undefined ? {} : { limit: filters.limit }) });

export interface InvestigationList {
  readonly state: ListState;
  readonly showMore: () => void;
  readonly retry: () => void;
  readonly replaceRow: (item: InvestigationListItem) => void;
  readonly removeRow: (id: string, note: string) => void;
  readonly focusTaken: () => void;
  /** Drops what is held and reads the first page again, for another list's answer that what may be read has changed. */
  readonly invalidate: () => void;
  /** Drops the rows held for a person left with no grant, who is listed none; a first page on its way is asked for again instead. */
  readonly dropRows: () => void;
  /** Whether a row's words may be drawn under the access the person has now; a row that may not is covered until the list is read again. */
  readonly mayDraw: (row: ListRow) => boolean;
  /** Whether a source may be asked about a row. */
  readonly mayAsk: (row: ListRow) => boolean;
  readonly reread: () => void;
}

/** The pages of the caller's investigations for the filters given. A change of the filters reads the first page again and ignores what an earlier read answers late; the rows on screen stay until the new ones come, unless the server says the pages are no longer good, which `onInvalidated` is told of too. */
export function useInvestigationList(client: ApiClient, filters: ListFilters, held = false, onInvalidated?: () => void, rows: { readonly lostSourcesReadElsewhere?: boolean } = {}): InvestigationList {
  const [state, dispatch] = useReducer(reduceList, INITIAL);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const moreInFlight = useRef(false);
  const latest = useRef(state);
  latest.current = state;
  const { status, sourceId, text, deleted, limit } = filters;
  const oversight = filters.oversight === true;

  const readPage = useCallback(
    (cursor: string | undefined, signal: AbortSignal): Promise<ApiResult<InvestigationListResponse | OversightListResponse>> => {
      const query = { ...querySoFar({ status, sourceId, text, deleted, ...(limit === undefined ? {} : { limit }) }), ...(cursor === undefined ? {} : { cursor }) };
      return oversight ? client.listOversightPage(query, signal) : client.listInvestigationPage(query, signal);
    },
    [client, status, sourceId, text, deleted, limit, oversight],
  );

  const loadFirst = useCallback(() => {
    generation.current += 1;
    const mine = generation.current;
    moreInFlight.current = false;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    dispatch({ type: 'first-started', oversight });
    void boundedRead((signal) => readPage(undefined, signal), abort.signal).then((result) => {
      if (generation.current !== mine) return;
      if (result.ok) dispatch({ type: 'first-answered', items: result.value.items, matching: result.value.matching.value, savedViews: result.value.counts.savedViews.count.value, all: result.value.counts.all?.value, nextCursor: result.value.nextCursor, retentionDays: result.value.retention?.deletedInvestigationsDays });
      else dispatch({ type: 'failed', where: 'first', failure: result.failure });
    });
  }, [readPage, oversight]);

  useEffect(() => {
    if (held) return undefined;
    loadFirst();
    return () => {
      generation.current += 1;
      controller.current?.abort();
    };
  }, [loadFirst, held]);

  useEffect(() => {
    if (state.refocusFirst && state.items?.length === 0 && !state.loading) loadFirst();
  }, [state.refocusFirst, state.items, state.loading, loadFirst]);

  const startOver = useCallback(
    (refocus: boolean) => {
      dispatch({ type: 'invalidated', refocus });
      loadFirst();
    },
    [loadFirst],
  );

  // a tab that was left can still ask for this: it is the list of the filters on screen that is read again
  const startOverNow = useRef(startOver);
  startOverNow.current = startOver;
  const invalidate = useCallback(() => startOverNow.current(false), []);

  const dropRows = useCallback(() => {
    if (latest.current.loading) {
      startOverNow.current(false);
      return;
    }
    generation.current += 1;
    moreInFlight.current = false;
    controller.current?.abort();
    dispatch({ type: 'rows-dropped' });
  }, []);

  const showMore = useCallback(() => {
    const shown = latest.current;
    if (moreInFlight.current || shown.loadingMore || shown.loading || shown.nextCursor === null) return;
    moreInFlight.current = true;
    const mine = generation.current;
    const cursor = shown.nextCursor;
    dispatch({ type: 'more-started' });
    void boundedRead((signal) => readPage(cursor, signal), controller.current?.signal).then((result) => {
      if (generation.current !== mine) return;
      moreInFlight.current = false;
      if (result.ok) dispatch({ type: 'more-answered', items: result.value.items, matching: result.value.matching.value, nextCursor: result.value.nextCursor });
      else if (result.failure.code === 'CURSOR_INVALIDATED') {
        onInvalidated?.();
        startOver(true);
      }
      else dispatch({ type: 'failed', where: 'more', failure: result.failure });
    });
  }, [readPage, startOver, onInvalidated]);

  const { mayDraw, mayAsk, reread } = useSavedRows(state.items, loadFirst, rows);

  return {
    mayDraw,
    mayAsk,
    reread,
    // the rows of the other list are never drawn, not even before the new read starts
    state: switchedTo(state, oversight),
    showMore,
    retry: loadFirst,
    invalidate,
    dropRows,
    replaceRow: useCallback((item) => dispatch({ type: 'replace-row', item }), []),
    removeRow: useCallback((id, note) => dispatch({ type: 'remove-row', id, note }), []),
    focusTaken: useCallback(() => dispatch({ type: 'focus-taken' }), []),
  };
}
