import type { ReactNode } from 'react';

export interface Column<Row> {
  readonly header: string;
  /** What a screen reader calls the column when the visible heading says less. */
  readonly headerName?: string;
  readonly className?: string;
  /** The column that names the row. */
  readonly names?: true;
  readonly cell: (row: Row) => ReactNode;
}

interface Props<Row extends { readonly key: string }> {
  readonly label: string;
  /** Gives the table its column widths in the stylesheet. */
  readonly layout: string;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
}

const cellClass = (column: Column<never>): string => (column.className === undefined ? 'table-cell' : `table-cell ${column.className}`);

export function RowTable<Row extends { readonly key: string }>({ label, layout, columns, rows }: Props<Row>) {
  return (
    <div role="table" aria-label={label} className={`table-grid ${layout}`}>
      <div role="rowgroup" className="table-head">
        <div role="row" className="table-row table-row-head">
          {columns.map((column) => (
            <span key={column.header} role="columnheader" className={cellClass(column)} aria-label={column.headerName}>
              {column.header}
            </span>
          ))}
        </div>
      </div>
      <div role="rowgroup">
        {rows.map((row) => (
          <div key={row.key} role="row" className="table-row">
            {columns.map((column) => (
              <span key={column.header} role={column.names === true ? 'rowheader' : 'cell'} className={cellClass(column)}>
                {column.cell(row)}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
