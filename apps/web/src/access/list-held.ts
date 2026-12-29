import { useEffect, useRef } from 'react';
import type { ClientState } from '../state/client-state.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { contentOf, madeOf, standingOf, type Held } from './gate.js';
import { heldAccessOf, heldUnderOf, tagsKeyOf, UNREAD, useListedRows } from './held-access.js';
import type { Made } from './held-made.js';

export interface Rows {
  /** What a listed row says; nothing while the record does not give the access it was read under. */
  content<C>(held: Held<C>): C | undefined;
  /** Whether a type is restricted for the person on any source: no total is drawn then. */
  readonly restricted: boolean;
  reread(): void;
}

/** One entry of a list: a row that may be drawn, or the place of every row of one source that may not. */
export type ListEntry<R> = { readonly row: R; readonly covered?: undefined } | { readonly row?: undefined; readonly covered: { readonly sourceId: string; readonly rows: readonly R[] } };

/** The rows of a list with one entry for each source's covered rows, where the first of them stood. */
export function bySource<R>(rows: readonly R[], sourceOf: (row: R) => string, mayDraw: (row: R) => boolean): readonly ListEntry<R>[] {
  const covered = new Map<string, R[]>();
  return rows.flatMap((row): readonly ListEntry<R>[] => {
    if (mayDraw(row)) return [{ row }];
    const sourceId = sourceOf(row);
    const earlier = covered.get(sourceId);
    if (earlier !== undefined) {
      earlier.push(row);
      return [];
    }
    const found = [row];
    covered.set(sourceId, found);
    return [{ covered: { sourceId, rows: found } }];
  });
}

/** Draws rows again as the record is read. A view drawn without the app's state draws everything. */
export function useRows(state: ClientState | undefined): Rows {
  const access = state === undefined ? undefined : heldAccessOf(state);
  const { me } = useStoreSelector(access?.record ?? UNREAD, (record) => record);
  return {
    content: <C>(held: Held<C>) => (state === undefined || standingOf(state, madeOf(held)) === undefined ? contentOf(held) : undefined),
    restricted: me?.sources.some((source) => access?.restricted(source.sourceId) === true) === true,
    reread: () => access?.reread(),
  };
}

/** Calls `heed` when the record stops giving what a row was read under: other access, a source no longer listed, or a first tag for a source it gave none. */
export function onRowsOutOfDate(state: ClientState, rows: () => readonly Held<unknown>[], heed: () => void): () => void {
  return onMadeOutOfDate(state, () => rows().map(madeOf), heed, false);
}

function onMadeOutOfDate(state: ClientState, rows: () => readonly Made[], heed: () => void, lostSourcesReadElsewhere: boolean): () => void {
  const access = heldAccessOf(state);
  const read = (): ReadonlyMap<string, string | undefined> => new Map((access.record.getState().me?.sources ?? []).map((source) => [source.sourceId, tagsKeyOf(heldUnderOf(source))]));
  let known = read();
  return access.record.subscribe(() => {
    const before = known;
    known = read();
    const moved = rows().some(({ sourceId, under }) => {
      if (sourceId === null || !access.watched()) return false;
      if (!known.has(sourceId)) return !lostSourcesReadElsewhere && before.has(sourceId);
      const key = known.get(sourceId);
      return key !== undefined && key !== before.get(sourceId) && key !== tagsKeyOf(under);
    });
    if (moved) heed();
  });
}

/**
 * Whether a row of a list of saved work may be drawn: its title is its source's words. The list is asked for again once the access a row was read under is no longer given. A row of the list of everyone's work
 * names no access and is not read under the person's own, so it is drawn as the server answers it. A caller that reads the list again itself when a source is no longer listed says so, so that it is read once.
 */
export function useSavedRows(
  rows: readonly { readonly sourceId: string }[] | undefined,
  readAgain: () => void,
  { lostSourcesReadElsewhere = false }: { readonly lostSourcesReadElsewhere?: boolean } = {},
): { readonly mayDraw: (row: { readonly sourceId: string }) => boolean; readonly mayAsk: (row: { readonly sourceId: string }) => boolean; readonly reread: () => void } {
  const state = useClientStateWhenProvided();
  const listed = useListedRows();
  const latest = useRef({ rows, readAgain });
  latest.current = { rows, readAgain };
  useEffect(() => {
    if (state === undefined) return undefined;
    return onMadeOutOfDate(
      state,
      () => (latest.current.rows ?? []).map((row) => ({ sourceId: row.sourceId, under: heldUnderOf(row) })),
      () => latest.current.readAgain(),
      lostSourcesReadElsewhere,
    );
  }, [state, lostSourcesReadElsewhere]);
  /** The pages that arrived under other access, each asked for again once: the record moved before they were here, so it does not move for them. */
  const late = useRef(new Set<string>());
  useEffect(() => {
    if (state === undefined) return;
    const access = heldAccessOf(state);
    if (!access.watched()) return;
    const out = (rows ?? []).flatMap((row) => {
      const now = tagsKeyOf(access.tagsOf(row.sourceId));
      const read = tagsKeyOf(heldUnderOf(row));
      return 'access' in row || now === undefined || now === read ? [] : [`${row.sourceId}\u0000${now}\u0000${read ?? ''}`];
    });
    if (out.length === 0) late.current.clear();
    if (out.every((pair) => late.current.has(pair))) return;
    for (const pair of out) late.current.add(pair);
    // either side may be the one that is behind
    access.reread();
    latest.current.readAgain();
  }, [state, rows]);
  return {
    mayDraw: (row) => 'access' in row || listed.mayDraw(row, true),
    // a read of a source about a row is the person's own, whoever's the row is: where people sign in, only of a source the record gives tags for
    mayAsk: (row) => {
      const access = state === undefined ? undefined : heldAccessOf(state);
      if (access?.watched() === true && !(access.offerable(row.sourceId) && access.tagsOf(row.sourceId) !== undefined)) return false;
      return 'access' in row || listed.mayDraw(row, true);
    },
    reread: () => {
      listed.reread();
      latest.current.readAgain();
    },
  };
}
