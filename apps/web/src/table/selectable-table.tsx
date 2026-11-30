import { useMemo } from 'react';
import { useTextMeasure } from './group-wrap.js';
import { RowTable, useViewport, type TableProps } from './row-table.js';
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT } from './row-window.js';
import { tableLines, withDrawnSummaries } from './table-lines.js';
import { useRowSelection } from './use-row-selection.js';

/** A table whose rows show and change the one selection. */
export function SelectableTable<Row extends { readonly key: string }>(props: Omit<TableProps<Row>, 'marks'>) {
  const { rows, groups, compact, scroller } = props;
  const view = useViewport(scroller);
  const measure = useTextMeasure();
  // a group row's summary lines wrap to the view's width, which sets its height
  const drawn = useMemo(() => (groups === undefined ? undefined : withDrawnSummaries(groups, view.width, measure)), [groups, view.width, measure]);
  const lines = useMemo(() => tableLines(rows, drawn, compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT), [rows, drawn, compact]);
  const marks = useRowSelection(lines.keys, scroller, lines.layout);
  return <RowTable {...props} groups={drawn} lines={lines} view={view} marks={marks} />;
}
