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
  return onMadeOutOfDate(state, () => rows().map(madeOf), heed);
}

function onMadeOutOfDate(state: ClientState, rows: () => readonly Made[], heed: () => void): () => void {
  const access = heldAccessOf(state);
  const read = (): ReadonlyMap<string, string | undefined> => new Map((access.record.getState().me?.sources ?? []).map((source) => [source.sourceId, tagsKeyOf(heldUnderOf(source))]));
  let known = read();
  return access.record.subscribe(() => {
    const before = known;
    known = read();
    const moved = rows().some(({ sourceId, under }) => {
      if (sourceId === null || !access.watched()) return false;
      if (!known.has(sourceId)) return before.has(sourceId);
      const key = known.get(sourceId);
      return key !== undefined && key !== before.get(sourceId) && key !== tagsKeyOf(under);
    });
    if (moved) heed();
  });
}

/**
 * Whether a row of a list of saved work may be drawn: its title is its source's words. The list is asked for again once the access a row was read under is no longer given. The list of everyone's work names no
 * access on its rows, so one of those goes only while its source gives no tag.
 */
export function useSavedRows(rows: readonly { readonly sourceId: string }[] | undefined, readAgain: () => void): { readonly mayDraw: (row: { readonly sourceId: string }) => boolean; readonly reread: () => void } {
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
    );
  }, [state]);
  return {
    mayDraw: (row) => ('access' in row ? state === undefined || !heldAccessOf(state).untagged(row.sourceId) : listed.mayDraw(row, true)),
    reread: () => {
      listed.reread();
      latest.current.readAgain();
    },
  };
}
