import { useEffect, useMemo } from 'react';
import { useStoreSelector } from '../state/store.js';
import { useClientState } from '../state/context.js';
import type { TabGrouping, TableTab } from '../state/presentation-state.js';
import { foldedAnnouncement, openedForSelection } from './group-copy.js';
import { groupRows, type GroupCell, type RowGroup } from './row-groups.js';
import type { TableGroups } from './table-lines.js';

const NO_SUMMARIES: ReadonlyMap<string, readonly string[]> = new Map();

interface Options<Row> {
  readonly tab: TableTab;
  /** The tab's rows as listed: after its search and filters, in its sort's order. */
  readonly rows: readonly Row[];
  readonly grouping: TabGrouping | undefined;
  /** Where a row goes under the grouping; nothing while the grouping cannot be read, as before its property is known. */
  readonly cellOf: ((row: Row) => GroupCell) | undefined;
  /** Each group's summary lines, by its key. */
  readonly summariesOf?: ((groups: readonly RowGroup<Row>[]) => ReadonlyMap<string, readonly string[]>) | undefined;
  /** Under 1100 px the summary lines stand under the group's name. */
  readonly narrow: boolean;
  readonly say: (said: string) => void;
}

/** A tab's grouping as its table draws it, over the rows its search and filters leave; nothing while its rows are not grouped. */
export function useTabGroups<Row extends { readonly key: string }>({ tab, rows, grouping, cellOf, summariesOf, narrow, say }: Options<Row>): TableGroups<Row> | undefined {
  const state = useClientState();
  const groups = useMemo(() => (grouping === undefined || cellOf === undefined ? undefined : groupRows(rows, cellOf)), [grouping, rows, cellOf]);
  const summaries = useMemo(() => (groups === undefined || summariesOf === undefined ? NO_SUMMARIES : summariesOf(groups)), [groups, summariesOf]);
  const folded = grouping?.folded;
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  // a group opened to show a row the table brought into view folds again once no selected item is left in it, unless the person folded or unfolded it since; kept with the grouping, so a closed drawer does not lose it
  const opened = grouping?.opened;
  useEffect(() => {
    for (const key of opened ?? []) {
      const group = groups?.find((candidate) => candidate.key === key);
      if (group !== undefined && group.rows.some((row) => selection.has(row.key))) continue;
      state.presentation.setTableGroupFolded(tab, key, group !== undefined);
    }
  }, [opened, selection, groups, state, tab]);
  return useMemo(() => {
    if (groups === undefined || folded === undefined) return undefined;
    return {
      id: grouping?.grouping.by === 'property' ? grouping.grouping.column : 'type',
      groups,
      folded,
      summaries,
      narrow,
      onFold: (group, fold) => {
        state.presentation.setTableGroupFolded(tab, group.key, fold);
        say(foldedAnnouncement(group.name, fold));
      },
      reveal: (item) => {
        const group = groups.find((candidate) => folded.has(candidate.key) && candidate.rows.some((row) => row.key === item));
        if (group === undefined) return false;
        state.presentation.setTableGroupFolded(tab, group.key, false, true);
        say(openedForSelection(group.name));
        return true;
      },
    };
  }, [grouping, groups, folded, summaries, narrow, state, tab, say]);
}
