import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { contentOf, madeOf, standingOf, type Held } from './gate.js';
import { heldAccessOf, heldUnderOf, tagsKeyOf, UNREAD } from './held-access.js';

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
  const access = heldAccessOf(state);
  const read = (): ReadonlyMap<string, string | undefined> => new Map((access.record.getState().me?.sources ?? []).map((source) => [source.sourceId, tagsKeyOf(heldUnderOf(source))]));
  let known = read();
  return access.record.subscribe(() => {
    const before = known;
    known = read();
    const moved = rows().some((row) => {
      const { sourceId, under } = madeOf(row);
      if (sourceId === null || !access.watched()) return false;
      if (!known.has(sourceId)) return before.has(sourceId);
      const key = known.get(sourceId);
      return key !== undefined && key !== before.get(sourceId) && key !== tagsKeyOf(under);
    });
    if (moved) heed();
  });
}
