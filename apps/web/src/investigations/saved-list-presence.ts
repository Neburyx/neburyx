import type { ClientState } from '../state/client-state.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';

/** The investigations the caller is known to have a saved checked list of: as the read of each said, and as a save on this page added. */
export interface SavedListPresence {
  readonly held: ReadableStore<ReadonlySet<string>>;
  /** The investigations a read answered for, yes or no, or a save on this page made: the rest are unknown. */
  readonly told: ReadableStore<ReadonlySet<string>>;
  /** Taken before a read of an investigation and handed back with its answer, so that a read that began before a save on this page never takes that save's list away. */
  readStarted(): number;
  /** What a read said: yes or no, or nothing where the server could not tell, which leaves the investigation unknown. */
  fromRead(investigationId: string, has: boolean | undefined, started: number): void;
  saved(investigationId: string): void;
  /** Saved where a read or a save on this page said so, none where a read said no, unknown where nothing has said. */
  statusOf(investigationId: string): SavedListStatus;
}

type SavedListStatus = 'saved' | 'none' | 'unknown';

const presences = new WeakMap<ClientState, SavedListPresence>();

/** The one record of saved lists of a client state: it lives as long as the state does, so that Back and Forward find what the read of an investigation said without reading it again. */
export function savedListPresenceOf(state: ClientState): SavedListPresence {
  let presence = presences.get(state);
  if (presence === undefined) {
    const store = createStore<ReadonlySet<string>>(new Set());
    const savedAt = new Map<string, number>();
    const told = createStore<ReadonlySet<string>>(new Set());
    const tell = (investigationId: string, known: boolean): void => {
      const now = told.getState();
      if (now.has(investigationId) === known) return;
      const next = new Set(now);
      if (known) next.add(investigationId);
      else next.delete(investigationId);
      told.setState(next);
    };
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
      told: readable(told),
      readStarted: () => tick,
      fromRead: (investigationId, has, started) => {
        if (has !== true && (savedAt.get(investigationId) ?? -1) > started) return;
        tell(investigationId, has !== undefined);
        set(investigationId, has === true);
      },
      saved: (investigationId) => {
        tick += 1;
        savedAt.set(investigationId, tick);
        tell(investigationId, true);
        set(investigationId, true);
      },
      statusOf: (investigationId) => (store.getState().has(investigationId) ? 'saved' : told.getState().has(investigationId) ? 'none' : 'unknown'),
    };
    presences.set(state, presence);
  }
  return presence;
}
