import type { ApiClient } from '../api/client.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { answeredData, type ShellData } from '../shell/shell-data.js';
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

/**
 * For a signed-in person, each time their record is read: what is held of a source it no longer names is dropped, and `purge` runs when a source named before is gone, for the reads held outside the
 * client state. The investigation on screen is asked about first, since a source that was removed from the configuration, with the grant still held, leaves an open tab as it was; any other answer
 * drops it too, and its page asks again and shows what the server says.
 */
export function bindLostSources(state: ClientState, client: ApiClient, shell: ReadableStore<ShellData>, purge: () => void): void {
  let followed: unknown;
  let named: ReadonlySet<string> = new Set();
  const ask = async (id: string): Promise<void> => {
    const answer = await client.getInvestigation(id);
    if (answer.ok || state.investigation.getState().id !== id) return;
    draftSyncOf(state, client).discard(id);
    state.forget(id);
    state.unbindSource();
    const store = storeOf(state);
    store.setState({ id, times: (store.getState()?.times ?? 0) + 1 });
  };
  const check = (): void => {
    const me = answeredData(shell.getState().me);
    if (me === undefined || me === followed) return;
    followed = me;
    if (me.identityMode === 'none') return;
    const listed = new Set(me.sources.map((source) => source.sourceId));
    const lost = [...named].some((sourceId) => !listed.has(sourceId));
    named = listed;
    const shown = state.dropLostSources(listed);
    if (lost) purge();
    if (shown !== undefined) void ask(shown);
  };
  shell.subscribe(check);
  check();
}
