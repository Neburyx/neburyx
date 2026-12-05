/** Why a cell holds no value: it has no value, its item was not read, its type does not list the column, or the value is masked. */
type CellBlank = 'empty' | 'unavailable' | 'notMapped' | 'masked';

/** What a cell holds for narrowing: a value with the text the table shows for it (and, when a values filter groups it under a shorter name, that name), several such values in turn, or why it has none. */
export type CellReading =
  | { readonly blank: CellBlank }
  | { readonly kind: string; readonly value: unknown; readonly text: string; readonly choice?: string }
  | { readonly cut: true; readonly text: string; readonly limit: number }
  | { readonly parts: readonly CellReading[] };

/** How a column is narrowed. */
export type FilterKind = 'text' | 'values' | 'number' | 'date';

/** A choice of a values filter: a shown value, or the rows of a column with no value or whose type does not list it. */
export type ValueChoice = { readonly value: string } | { readonly blank: 'empty' | 'notMapped' };

/** The filter of one column as typed or ticked; bounds are kept as typed, so a value that cannot be read yet is still in its field. */
export type ColumnFilter =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'values'; readonly chosen: readonly ValueChoice[] }
  | { readonly kind: 'number'; readonly minimum: string; readonly maximum: string }
  | { readonly kind: 'date'; readonly from: string; readonly to: string };

/** The narrowing of one tab: its search text and one filter per column ID. */
export interface TabNarrowing {
  readonly search: string;
  readonly filters: ReadonlyMap<string, ColumnFilter>;
}

export const NO_NARROWING: TabNarrowing = { search: '', filters: new Map() };

export const emptyFilter = (kind: FilterKind): ColumnFilter => {
  switch (kind) {
    case 'text':
      return { kind, text: '' };
    case 'values':
      return { kind, chosen: [] };
    case 'number':
      return { kind, minimum: '', maximum: '' };
    case 'date':
      return { kind, from: '', to: '' };
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
};

export const choiceKey = (choice: ValueChoice): string => ('value' in choice ? `value:${choice.value}` : `blank:${choice.blank}`);

/** The narrowing with one column's filter set, or removed when `filter` is undefined. The filter keeps the kind it was set with until it is removed. */
export function withFilter(narrowing: TabNarrowing, column: string, filter: ColumnFilter | undefined): TabNarrowing {
  const filters = new Map(narrowing.filters);
  if (filter === undefined) filters.delete(column);
  else filters.set(column, filter);
  return { ...narrowing, filters };
}

export const withSearch = (narrowing: TabNarrowing, search: string): TabNarrowing => ({ ...narrowing, search });

/** The narrowing left once only `shown` columns remain: a filter on a column turned off is dropped, so nothing that cannot be seen narrows the rows. */
export function forShownColumns(narrowing: TabNarrowing, shown: ReadonlySet<string>): TabNarrowing {
  const kept = [...narrowing.filters].filter(([column]) => shown.has(column));
  return kept.length === narrowing.filters.size ? narrowing : { ...narrowing, filters: new Map(kept) };
}

/**
 * The narrowing left once personal data is masked: each filter on a personal-data column is dropped, and the search text too when it matched such a cell just before, since it
 * named a value that is now masked. `dropped` says whether anything went, so the change is announced once.
 */
export function underMask(narrowing: TabNarrowing, isPersonal: (column: string) => boolean, searchMatchedPersonal: boolean): { readonly narrowing: TabNarrowing; readonly dropped: boolean } {
  const kept = [...narrowing.filters].filter(([column]) => !isPersonal(column));
  const searchGoes = searchMatchedPersonal && narrowing.search.trim() !== '';
  const dropped = kept.length !== narrowing.filters.size || searchGoes;
  if (!dropped) return { narrowing, dropped };
  return { narrowing: { search: searchGoes ? '' : narrowing.search, filters: new Map(kept) }, dropped };
}
