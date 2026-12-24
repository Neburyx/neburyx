import type { ApiClient } from '../api/client.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { answeredData, type ShellData } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import type { ReadableStore } from '../state/store.js';
import { noteDropped } from './dropped.js';
import { holdOutsideReads } from './outside-reads.js';

/**
 * For a signed-in person, each time their record is read: what is held of a source an earlier record named and this one does not is dropped, and `purge` runs, for the reads held outside the
 * client state. The investigation on screen is asked about first, since a source that was removed from the configuration, with the grant still held, leaves an open tab as it was; any other answer
 * drops it too, and its page asks again and shows what the server says.
 */
export function bindLostSources(state: ClientState, client: ApiClient, shell: ReadableStore<ShellData>, purge: () => void): void {
  let followed: unknown;
  let named: ReadonlySet<string> = new Set();
  holdOutsideReads(state, purge);
  const ask = async (id: string): Promise<void> => {
    const answer = await client.getInvestigation(id);
    if (answer.ok || state.investigation.getState().id !== id) return;
    draftSyncOf(state, client).discard(id);
    state.forget(id);
    state.unbindSource();
    noteDropped(state, id);
  };
  const check = (): void => {
    const me = answeredData(shell.getState().me);
    if (me === undefined || me === followed) return;
    followed = me;
    if (me.identityMode === 'none') return;
    const listed = new Set(me.sources.map((source) => source.sourceId));
    const gone = new Set([...named].filter((sourceId) => !listed.has(sourceId)));
    named = listed;
    if (gone.size === 0) return;
    const shown = state.dropLostSources(gone);
    purge();
    if (shown !== undefined) void ask(shown);
  };
  shell.subscribe(check);
  check();
}
