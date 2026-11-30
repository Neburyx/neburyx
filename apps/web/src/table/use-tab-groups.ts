import { useMemo } from 'react';
import { useClientState } from '../state/context.js';
import type { TabGrouping, TableTab } from '../state/presentation-state.js';
import { foldedAnnouncement } from './group-copy.js';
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
export function useTabGroups<Row>({ tab, rows, grouping, cellOf, summariesOf, narrow, say }: Options<Row>): TableGroups<Row> | undefined {
  const state = useClientState();
  const groups = useMemo(() => (grouping === undefined || cellOf === undefined ? undefined : groupRows(rows, cellOf)), [grouping, rows, cellOf]);
  const summaries = useMemo(() => (groups === undefined || summariesOf === undefined ? NO_SUMMARIES : summariesOf(groups)), [groups, summariesOf]);
  const folded = grouping?.folded;
  return useMemo(() => {
    if (groups === undefined || folded === undefined) return undefined;
    return {
      groups,
      folded,
      summaries,
      narrow,
      onFold: (group, fold) => {
        state.presentation.setTableGroupFolded(tab, group.key, fold);
        say(foldedAnnouncement(group.name, fold));
      },
    };
  }, [groups, folded, summaries, narrow, state, tab, say]);
}
