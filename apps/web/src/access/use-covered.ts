import type { ElementRef } from '@neburyx/contracts';
import { shownTitleOf } from '../cut/cut-label.js';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { heldAccessOf, heldUnderOf } from './held-record.js';

/**
 * Whether what the shown source drew may not stay on screen: a signed-in person's record cannot be read or is being read for a refused request, lists the source with no tag, or names another access than the investigation was
 * answered under. Never where nobody's record is read.
 */
export function useCovered(state: ClientState): boolean {
  const sourceId = useStoreSelector(state.investigation, (held) => held.sourceId);
  const moved = useAccessMoved(state);
  const access = heldAccessOf(state);
  return useStoreSelector(access.record, (record) => coveredBy(access, record, sourceId, moved));
}

type RecordRead = ReturnType<ReturnType<typeof heldAccessOf>['record']['getState']>;

function coveredBy(access: ReturnType<typeof heldAccessOf>, { me, failed, checking }: RecordRead, sourceId: string | null, moved: boolean): boolean {
  if (sourceId === null || me === undefined || !access.watched()) return false;
  if (failed || checking?.has(sourceId) === true) return true;
  const listed = me.sources.find((source) => source.sourceId === sourceId);
  // a source that is not listed is removed, or its grant is gone and what is held of it is dropped elsewhere
  if (listed === undefined) return false;
  return (listed.access === undefined && heldUnderOf(listed) === undefined) || moved;
}

function namesOtherAccess(access: ReturnType<typeof heldAccessOf>, { me, failed }: RecordRead, sourceId: string | null, readUnder: string | undefined): boolean {
  if (readUnder === undefined || me === undefined || failed || !access.watched()) return false;
  const now = me.sources.find((source) => source.sourceId === sourceId)?.access;
  return now !== undefined && now !== readUnder;
}

/** Whether the record names another access than the shown investigation was answered under. Never where nobody's record is read, and not while the record cannot be read. */
export function useAccessMoved(state: ClientState): boolean {
  const sourceId = useStoreSelector(state.investigation, (held) => held.sourceId);
  const readUnder = useStoreSelector(state.investigation, (held) => held.access);
  const access = heldAccessOf(state);
  return useStoreSelector(access.record, (record) => namesOtherAccess(access, record, sourceId, readUnder));
}

/** The same, asked once. */
export function accessMoved(state: ClientState): boolean {
  const { sourceId, access: readUnder } = state.investigation.getState();
  const access = heldAccessOf(state);
  return namesOtherAccess(access, access.record.getState(), sourceId, readUnder);
}

/** Whether it is covered, asked once. */
export function isCovered(state: ClientState): boolean {
  const access = heldAccessOf(state);
  return coveredBy(access, access.record.getState(), state.investigation.getState().sourceId, accessMoved(state));
}

/** What a drawn element is called, and nothing while the source is covered: for what is drawn outside the cover. */
export function nodeTitleOf(state: ClientState, ref: ElementRef): string | undefined {
  if (isCovered(state)) return undefined;
  return shownTitleOf(state.loadedGraph().nodes.find((node) => node.ref.sourceId === ref.sourceId && node.ref.entityType === ref.entityType && node.ref.stableId === ref.stableId));
}

/** The title of the shown investigation, and none while it is covered: it may be made from what the source holds. */
export function useShownTitle(state: ClientState): string | undefined {
  const covered = useCovered(state);
  const title = useStoreSelector(state.investigation, (held) => held.record?.title);
  return covered ? undefined : title;
}
