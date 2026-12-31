import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AssistantThreadListResponse } from '@neburyx/contracts';
import type { ApiFailure } from '../../api/client.js';
import { useApiClient } from '../../api/client-context.js';
import { heldAccessOf, heldUnderOf, tagsKeyOf } from '../../access/held-access.js';
import { useClientState } from '../../state/context.js';
import { useStoreSelector } from '../../state/store.js';
import { boundedRead } from '../../api/read-wait.js';
import { SETTLE_RETRY_MS } from '../settle-retry.js';
import { useQuiet } from '../../waiting.js';
import { isAiOff } from '../../api/ai-off.js';
import { useRereadAiWhenProvided } from '../../shell/shell-data.js';

export type ChatRow = AssistantThreadListResponse['items'][number];

/** What the list of chats holds: the rows of the pages read so far, the cursor of the next page, and how the read of the first page and the read of more are going. A failure keeps the rows that were shown. */
export interface ChatListState {
  readonly rows: readonly ChatRow[];
  readonly nextCursor: string | null;
  /** What a close does with a chat, as the last read said. */
  readonly retention?: AssistantThreadListResponse['retention'];
  readonly first: 'loading' | 'ready' | 'failed';
  readonly firstFailure: ApiFailure | undefined;
  readonly more: 'idle' | 'loading' | 'failed';
  readonly moreFailure: ApiFailure | undefined;
}

/** The most pages a reread reads to give back the chats that were shown: each page is bounded by the server, so the reread is too. */
const MAX_REREAD_PAGES = 10;

/** A list read longer ago than this is read again when the person points at it or moves into it: a tab switch or a click in a window that was already focused sends no event of its own. */
const STALE_AFTER_MS = 3000;

const START: ChatListState = { rows: [], nextCursor: null, first: 'loading', firstFailure: undefined, more: 'idle', moreFailure: undefined };

/**
 * The caller's chats for a search text (none for no search), read again whenever `trigger` changes or `reload` is called. Only the answer of the newest read is applied: a stale one is dropped. A cursor the server no longer accepts
 * (`CURSOR_INVALIDATED`) starts again from the first page, keeping the rows on screen until it answers.
 */
export function useChatList(query: string | undefined, trigger: unknown): { readonly state: ChatListState; readonly hidden: boolean; /** Set where rows are left out and nothing more is read by itself: their sources, and what asks again. */ readonly held: { readonly sources: readonly { readonly sourceId: string; readonly name: string }[]; readonly again: () => void } | undefined; readonly reload: () => void; readonly turnAnswered: (investigationId: string | null) => void; readonly refreshIfOld: () => void; readonly loadMore: () => void; /** Whether the list read holds a row of the investigation, drawn or left out. */ readonly listed: (investigationId: string) => boolean } {
  const client = useApiClient();
  const rereadAi = useRereadAiWhenProvided();
  const access = heldAccessOf(useClientState());
  const personRecord = useStoreSelector(access.record, (value) => value);
  const record = personRecord.me;
  // the access to every source, as one key
  const accessKey = JSON.stringify(record?.sources.map((source) => [source.sourceId, tagsKeyOf(heldUnderOf(source))]) ?? []);
  const [state, setState] = useState<ChatListState>(START);
  const [reloads, setReloads] = useState(0);
  const generation = useRef(0);
  const held = useRef(state);
  held.current = state;

  const lastQuery = useRef(query);
  /** A turn was answered in this chat: read until its row shows one more turn than before (or a few tries have passed). */
  const waiting = useRef<{ readonly investigationId: string; readonly turns: number; attempt: number } | undefined>(undefined);
  const retry = useRef<number | undefined>(undefined);
  const lastRead = useRef(Date.now());
  /** How many chats of the list with no search were read: the list that comes back when a search is cleared keeps that many. */
  const plainCount = useRef(0);
  /** Show more was pressed while the first page was being read again (a pointer entering the column starts such a read just before the press): the next page is read once that read has answered. */
  const wantMore = useRef(false);
  /** A read of the first page was asked for and has not answered: set at once by the ask, so that a press on Show more made before the read has begun waits for it too. */
  const refreshing = useRef(false);

  useEffect(() => {
    generation.current += 1;
    const mine = generation.current;
    const controller = new AbortController();
    // a reread for the same search keeps as many pages as were shown; a new search starts from its first page
    const previousQuery = lastQuery.current;
    const keep = query === undefined ? plainCount.current : previousQuery === query ? held.current.rows.length : 0;
    lastQuery.current = query;
    // a press on Show more that waits for this read keeps showing Loading…; one made for another search is let go
    if (query !== previousQuery) wantMore.current = false;
    setState((current) => ({ ...current, first: 'loading', firstFailure: undefined, more: wantMore.current ? 'loading' : 'idle', moreFailure: undefined }));
    const search = query === undefined ? {} : { q: query };
    // one wait covers the whole read, which for a reread is up to the pages it keeps
    const readPages = async (signal: AbortSignal) => {
      let result = await client.listAssistantThreads(search, signal);
      let pages = 1;
      let rows: readonly ChatRow[] = result.ok ? result.value.items : [];
      while (result.ok && result.value.nextCursor !== null && rows.length < keep && pages < MAX_REREAD_PAGES) {
        const next = await client.listAssistantThreads({ cursor: result.value.nextCursor, ...search }, signal);
        pages += 1;
        if (!next.ok) {
          // the first page was read: what could not be read again is left to Show more
          result = { ok: true, value: { ...result.value, items: [...rows] } };
          break;
        }
        const seen = new Set(rows.map((row) => row.investigationId));
        rows = [...rows, ...next.value.items.filter((row) => !seen.has(row.investigationId))];
        result = { ok: true, value: { ...next.value, items: [...rows] } };
      }
      return result;
    };
    void boundedRead(readPages, controller.signal).then((result) => {
      if (mine !== generation.current) return;
      refreshing.current = false;
      lastRead.current = Date.now();
      if (query === undefined && result.ok) plainCount.current = result.value.items.length;
      const wait = waiting.current;
      if (!result.ok) wantMore.current = false;
      if (wait !== undefined && !result.ok) waiting.current = undefined;
      if (!result.ok && isAiOff(result.failure)) rereadAi('assistant');
      if (wait !== undefined && result.ok) {
        const row = result.value.items.find((item) => item.investigationId === wait.investigationId);
        if (query !== undefined || (row !== undefined && row.turns > wait.turns) || wait.attempt >= SETTLE_RETRY_MS.length) waiting.current = undefined;
        else {
          const delay = SETTLE_RETRY_MS[wait.attempt] ?? 0;
          wait.attempt += 1;
          retry.current = window.setTimeout(() => setReloads((count) => count + 1), delay);
        }
      }
      setState((current) => (result.ok ? { rows: result.value.items, nextCursor: result.value.nextCursor, retention: result.value.retention, first: 'ready', firstFailure: undefined, more: wantMore.current && result.value.nextCursor !== null ? 'loading' : 'idle', moreFailure: undefined } : { ...current, first: 'failed', firstFailure: result.failure, more: 'idle' }));
    });
    return () => {
      generation.current += 1;
      controller.abort();
      window.clearTimeout(retry.current);
    };
  }, [client, query, trigger, reloads, accessKey, rereadAi]);

  const reload = useCallback(() => setReloads((count) => count + 1), []);

  const refreshIfOld = useCallback(() => {
    if (held.current.first !== 'ready' || held.current.more === 'loading' || Date.now() - lastRead.current < STALE_AFTER_MS) return;
    refreshing.current = true;
    setReloads((count) => count + 1);
  }, []);

  const turnAnswered = useCallback((investigationId: string | null) => {
    const before = investigationId === null ? undefined : held.current.rows.find((row) => row.investigationId === investigationId);
    waiting.current = investigationId === null ? undefined : { investigationId, turns: before?.turns ?? 0, attempt: 0 };
    setReloads((count) => count + 1);
  }, []);

  const fetchMore = useCallback((fromWait: boolean) => {
    const current = held.current;
    if (current.nextCursor === null || (current.more === 'loading' && !fromWait)) return;
    if ((current.first === 'loading' || refreshing.current) && !fromWait) {
      wantMore.current = true;
      setState((now) => ({ ...now, more: 'loading', moreFailure: undefined }));
      return;
    }
    const cursor = current.nextCursor;
    const mine = generation.current;
    setState((now) => ({ ...now, more: 'loading', moreFailure: undefined }));
    void boundedRead((signal) => client.listAssistantThreads({ cursor, ...(query === undefined ? {} : { q: query }) }, signal)).then((result) => {
      if (mine !== generation.current) return;
      if (result.ok) {
        setState((now) => {
          const seen = new Set(now.rows.map((row) => row.investigationId));
          if (query === undefined) plainCount.current = now.rows.length + result.value.items.filter((row) => !seen.has(row.investigationId)).length;
          return { ...now, rows: [...now.rows, ...result.value.items.filter((row) => !seen.has(row.investigationId))], nextCursor: result.value.nextCursor, retention: result.value.retention, more: 'idle', moreFailure: undefined };
        });
      } else if ('code' in result.failure && result.failure.code === 'CURSOR_INVALIDATED') {
        setState((now) => ({ ...now, more: 'idle', moreFailure: undefined }));
        setReloads((count) => count + 1);
      } else {
        if (isAiOff(result.failure)) rereadAi('assistant');
        setState((now) => ({ ...now, more: 'failed', moreFailure: result.failure }));
      }
    });
  }, [client, query, rereadAi]);

  const loadMore = useCallback(() => fetchMore(false), [fetchMore]);

  // the press that waited for a read of the first page: made once that read has answered
  useEffect(() => {
    if (state.first !== 'ready' || !wantMore.current) return;
    wantMore.current = false;
    if (held.current.nextCursor !== null) fetchMore(true);
  }, [state.first, fetchMore]);

  // a row is drawn only under the access it was read under
  const standingOf = (row: ChatRow) => access.standing({ sourceId: row.sourceId, under: heldUnderOf(row) });
  const shown = useMemo(() => ({ ...state, rows: state.rows.filter((row) => standingOf(row) === 'current') }), [access, personRecord, state]);
  // a list with rows left out is not an empty one: the record, which a row can be newer than, and the list are read once more, and after that the person asks
  const hidden = shown.rows.length < state.rows.length;
  const readOnce = useRef(false);
  useEffect(() => {
    if (state.first !== 'ready') return;
    if (!hidden) readOnce.current = false;
    else if (!readOnce.current) {
      readOnce.current = true;
      access.reread();
      setReloads((count) => count + 1);
    }
  }, [state.rows]);
  // a read that is out says nothing of the rows left out until it has lasted; rows left out by a read that failed are said at once
  const slow = hidden && state.first === 'loading';
  const quiet = useQuiet(slow);
  // once said, a line stands until its rows can be drawn: a read made meanwhile, Retry's own included, does not take it from under the person
  const said = useRef(false);
  const stuck = hidden && (said.current || (state.first === 'loading' ? !quiet : state.first === 'failed' || readOnce.current || state.rows.some((row) => standingOf(row) === 'unchecked')));
  said.current = stuck;
  const retryHeld = useCallback(() => {
    readOnce.current = false;
    access.reread();
    setReloads((count) => count + 1);
  }, [access]);

  const out = new Map(state.rows.filter((row) => standingOf(row) !== 'current').map((row) => [row.sourceId, row.sourceAlias]));
  const leftOut = stuck ? { sources: [...out].map(([sourceId, name]) => ({ sourceId, name })), again: retryHeld } : undefined;

  const listed = (investigationId: string): boolean => state.rows.some((row) => row.investigationId === investigationId);
  return { state: shown, hidden, held: leftOut, reload, turnAnswered, refreshIfOld, loadMore, listed };
}
