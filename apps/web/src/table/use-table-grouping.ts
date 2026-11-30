import { useCallback, useMemo } from 'react';
import type { TableGrouping, TableTab } from '../state/presentation-state.js';
import { propertySpec, type ColumnSpec } from './columns.js';
import { groupChoices, groupSummaries, propertyGrouper, type PropertyReader } from './group-columns.js';
import type { GroupChoice } from './group-by.js';
import type { PropertyColumn } from './property-columns.js';
import type { GroupCell, RowGroup } from './row-groups.js';

interface Options<Row> {
  readonly tab: TableTab;
  readonly grouping: TableGrouping | undefined;
  /** Where a row goes when grouped by its type. */
  readonly typeCell: (row: Row) => GroupCell;
  readonly reader: PropertyReader;
  /** The properties the loaded types list. */
  readonly properties: readonly PropertyColumn[];
  readonly shown: readonly ColumnSpec[];
  /** The columns the mask rule takes over the listed rows. */
  readonly masked: ReadonlySet<string>;
}

export interface TabGroupingModel<Row> {
  readonly choices: readonly GroupChoice[];
  /** Where a row goes under a grouping; nothing while its property is not among the loaded types' properties. */
  readonly cellFor: (grouping: TableGrouping) => ((row: Row) => GroupCell) | undefined;
  readonly cellOf: ((row: Row) => GroupCell) | undefined;
  readonly summariesOf: (groups: readonly RowGroup<Row>[]) => ReadonlyMap<string, readonly string[]>;
}

/** What a tab's grouping offers and reads: the menu's choices, each row's group, and the group rows' summaries. */
export function useTableGrouping<Row extends { readonly key: string }>({ tab, grouping, typeCell, reader, properties, shown, masked }: Options<Row>): TabGroupingModel<Row> {
  const choices = useMemo(() => groupChoices(tab, properties, masked), [tab, properties, masked]);
  const cellFor = useCallback(
    (wanted: TableGrouping): ((row: Row) => GroupCell) | undefined => {
      if (wanted.by === 'type') return typeCell;
      // a property with a masked value in a listed row is never grouped by: its grouping is dropped in the same commit
      if (masked.has(wanted.column)) return undefined;
      const property = properties.find((candidate) => propertySpec(candidate).id === wanted.column);
      if (property === undefined) return undefined;
      const grouper = propertyGrouper(reader, property.key);
      return (row) => grouper(row.key);
    },
    [typeCell, properties, reader, masked],
  );
  const cellOf = useMemo(() => (grouping === undefined ? undefined : cellFor(grouping)), [grouping, cellFor]);
  const summariesOf = useMemo(() => groupSummaries<Row>(reader, shown, masked), [reader, shown, masked]);
  return { choices, cellFor, cellOf, summariesOf };
}
