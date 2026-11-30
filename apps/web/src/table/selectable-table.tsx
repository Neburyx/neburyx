import { useMemo } from 'react';
import { RowTable, type TableProps } from './row-table.js';
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT } from './row-window.js';
import { tableLines } from './table-lines.js';
import { useRowSelection } from './use-row-selection.js';

/** A table whose rows show and change the one selection. */
export function SelectableTable<Row extends { readonly key: string }>(props: Omit<TableProps<Row>, 'marks'>) {
  const { rows, groups, compact } = props;
  const lines = useMemo(() => tableLines(rows, groups, compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT), [rows, groups, compact]);
  const marks = useRowSelection(lines.keys, props.scroller, lines.layout);
  return <RowTable {...props} lines={lines} marks={marks} />;
}
