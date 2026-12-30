import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { currentSource, showsSyntheticBadge, sourceNameOf, type CurrentSource } from './current-source.js';
import { answeredData, overviewSources, useShellData } from './shell-data.js';

export interface CurrentSourceView {
  /** Undefined until the sources have been read once. */
  readonly current: CurrentSource | undefined;
  readonly showsSyntheticBadge: boolean;
}

export function useCurrentSource(overview = false): CurrentSourceView {
  const data = useShellData();
  const items = overview ? overviewSources(data) : answeredData(data.sources)?.items;
  const boundId = useStoreSelector(useClientState().investigation, (state) => state.sourceId);
  if (items === undefined) return { current: undefined, showsSyntheticBadge: false };
  const current = currentSource(items, overview ? null : boundId);
  return { current, showsSyntheticBadge: showsSyntheticBadge(current, items) };
}

export function useSourceName(sourceId: string): string {
  const answer = answeredData(useShellData().sources);
  return answer === undefined ? sourceId : sourceNameOf(answer.items, sourceId);
}

/** The name of the source the investigation is bound to: its alias once the sources are read, its ID until then; nothing while none is bound. */
export function useBoundSourceName(): string {
  const boundId = useStoreSelector(useClientState().investigation, (state) => state.sourceId);
  const name = useSourceName(boundId ?? '');
  return boundId === null ? '' : name;
}
