import type { ClientState } from '../state/client-state.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';

/** The investigations the caller is known to have a saved checked list of: as the read of each said, and as a save on this page added. */
export interface SavedListPresence {
  readonly held: ReadableStore<ReadonlySet<string>>;
  /** Taken before a read of an investigation and handed back with its answer, so that a read that began before a save on this page never takes that save's list away. */
  readStarted(): number;
  fromRead(investigationId: string, has: boolean, started: number): void;
  saved(investigationId: string): void;
}

const presences = new WeakMap<ClientState, SavedListPresence>();

/** The one record of saved lists of a client state: it lives as long as the state does, so that Back and Forward find what the read of an investigation said without reading it again. */
export function savedListPresenceOf(state: ClientState): SavedListPresence {
  let presence = presences.get(state);
  if (presence === undefined) {
    const store = createStore<ReadonlySet<string>>(new Set());
    const savedAt = new Map<string, number>();
    let tick = 0;
    const set = (investigationId: string, has: boolean): void => {
      const now = store.getState();
      if (now.has(investigationId) === has) return;
      const next = new Set(now);
      if (has) next.add(investigationId);
      else next.delete(investigationId);
      store.setState(next);
    };
    presence = {
      held: readable(store),
      readStarted: () => tick,
      fromRead: (investigationId, has, started) => {
        if (!has && (savedAt.get(investigationId) ?? -1) > started) return;
        set(investigationId, has);
      },
      saved: (investigationId) => {
        tick += 1;
        savedAt.set(investigationId, tick);
        set(investigationId, true);
      },
    };
    presences.set(state, presence);
  }
  return presence;
}
