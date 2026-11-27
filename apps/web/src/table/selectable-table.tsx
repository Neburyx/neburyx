import { RowTable, type TableProps } from './row-table.js';
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT } from './row-window.js';
import { useRowSelection } from './use-row-selection.js';

/** A table whose rows show and change the one selection. */
export function SelectableTable<Row extends { readonly key: string }>(props: Omit<TableProps<Row>, 'marks'>) {
  const marks = useRowSelection(props.rows.map((row) => row.key), props.scroller, props.compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT);
  return <RowTable {...props} marks={marks} />;
}
