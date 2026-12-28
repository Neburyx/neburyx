import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { heldAccessOf } from './held-record.js';

/**
 * Whether what the shown source drew may not stay on screen: a signed-in person's record cannot be read, lists the source with no access, or names another access than the investigation was
 * answered under. Never where nobody's record is read.
 */
export function useCovered(state: ClientState): boolean {
  const sourceId = useStoreSelector(state.investigation, (held) => held.sourceId);
  const readUnder = useStoreSelector(state.investigation, (held) => held.access);
  const access = heldAccessOf(state);
  return useStoreSelector(access.record, ({ me, failed }) => {
    if (sourceId === null || me === undefined || !access.watched()) return false;
    if (failed) return true;
    const listed = me.sources.find((source) => source.sourceId === sourceId);
    // a source that is not listed is removed, or its grant is gone and what is held of it is dropped elsewhere
    return listed !== undefined && (listed.access === undefined || (readUnder !== undefined && listed.access !== readUnder));
  });
}
