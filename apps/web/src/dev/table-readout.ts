const READOUT_MARKER = 'neburyx-dev-table-readout';
/** The name of the function a development table grid gets for reading its sets, so a browser check compares keys, not the few rows the window draws. */
export const READ_TABLE_SETS = 'readTableSets';

/**
 * The active tab's sets in order: listed (after its search and filters, folded groups' rows included), every line it lays out (group rows too), drawn and carried (the rows of
 * expanded groups), and the lines the window draws now, with the line that holds the grid's place when it stands outside the window, which stays drawn.
 */
export interface TableSets {
  readonly listed: readonly string[];
  readonly lines: readonly string[];
  readonly drawn: readonly string[];
  readonly carried: readonly string[];
  readonly window: { readonly start: number; readonly end: number; readonly kept: number | undefined };
}

/** Development builds only: puts the table's sets on its grid element, read when asked, so they are always the ones drawn last. */
export function publishTableSets(element: HTMLElement, read: () => TableSets): void {
  element.dataset['devTableReadout'] = READOUT_MARKER;
  Reflect.set(element, READ_TABLE_SETS, read);
}
