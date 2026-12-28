import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { heldAccessOf, heldUnderOf } from './held-record.js';

/**
 * Whether what the shown source drew may not stay on screen: a signed-in person's record cannot be read, lists the source with no tag, or names another access than the investigation was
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
    if (listed === undefined) return false;
    return (listed.access === undefined && heldUnderOf(listed) === undefined) || (readUnder !== undefined && listed.access !== readUnder);
  });
}

/** The title of the shown investigation, and none while it is covered: it may be made from what the source holds. */
export function useShownTitle(state: ClientState): string | undefined {
  const covered = useCovered(state);
  const title = useStoreSelector(state.investigation, (held) => held.record?.title);
  return covered ? undefined : title;
}
