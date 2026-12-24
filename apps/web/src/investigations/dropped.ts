import type { ClientState } from '../state/client-state.js';
import { createStore, readable, type ReadableStore, type Store } from '../state/store.js';

/** The investigation whose page has to ask for it again, with a count so that the same one can be named twice. */
interface Dropped {
  readonly id: string;
  readonly times: number;
}

const stores = new WeakMap<ClientState, Store<Dropped | undefined>>();

function storeOf(state: ClientState): Store<Dropped | undefined> {
  let store = stores.get(state);
  if (store === undefined) {
    store = createStore<Dropped | undefined>(undefined);
    stores.set(state, store);
  }
  return store;
}

export const droppedOf = (state: ClientState): ReadableStore<Dropped | undefined> => readable(storeOf(state));

/** Says that what was held of an investigation is dropped, so its page, when it is the one open, asks the server again. */
export function noteDropped(state: ClientState, id: string): void {
  const store = storeOf(state);
  store.setState({ id, times: (store.getState()?.times ?? 0) + 1 });
}
