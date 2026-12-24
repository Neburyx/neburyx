import type { ClientState } from '../state/client-state.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';

export interface AccessNotices {
  /** The investigation whose read said that less of its source is shown than when its draft was saved. */
  readonly notice: ReadableStore<string | undefined>;
  set(investigationId: string | undefined): void;
}

const held = new WeakMap<ClientState, AccessNotices>();

/** The one access notice of a client state, so the banner can be drawn by a component the open flow knows nothing of. */
export function accessNoticesOf(state: ClientState): AccessNotices {
  let notices = held.get(state);
  if (notices === undefined) {
    const store = createStore<string | undefined>(undefined);
    notices = { notice: readable(store), set: (next) => store.setState(next) };
    held.set(state, notices);
  }
  return notices;
}
