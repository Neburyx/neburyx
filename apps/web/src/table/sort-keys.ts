import { compareNumbers, FILTER_KINDS, momentKey, type FilterKind, type GraphProperty } from '@neburyx/contracts';
import type { SortDirection, TableSort } from '../state/presentation-state.js';

/** Why a cell holds no value to order by. Blank cells stand after the values, in this order, whichever way the column is sorted. */
const BLANKS = ['empty', 'unavailable', 'notMapped', 'masked'] as const;
export type Blank = (typeof BLANKS)[number];

/** What one cell is ordered by: a value of the column's kind with the text the table shows for it, a value that is several such values in turn, or the reason it has none. */
export type SortKey =
  | { readonly blank: Blank }
  | { readonly cut: true; readonly text: string; readonly limit: number }
  | { readonly kind: FilterKind; readonly value: unknown; readonly text: string; readonly literal?: true }
  | { readonly parts: readonly SortKey[] };

export const blankKey = (blank: Blank): SortKey => ({ blank });

/** A cut or left-out value: it stands after the whole values and is never compared, by its kept start or otherwise, with another. */
export const cutKey = (text: string, limit: number): SortKey => ({ cut: true, text, limit });
const isCutKey = (key: SortKey): key is Extract<SortKey, { readonly cut: true }> => 'cut' in key;

/** How many of the rows hold a cut value in the column: counted from the rows held, so exact. */
export function countCut<Row>(rows: readonly Row[], keyOf: (row: Row) => SortKey): number {
  const holdsCut = (key: SortKey): boolean => isCutKey(key) || ('parts' in key && key.parts.some(holdsCut));
  return rows.filter((row) => holdsCut(keyOf(row))).length;
}

const EMPTY_PART: SortKey = { blank: 'empty' };

/** Words, compared as the table shows them. */
export const textKey = (text: string): SortKey => ({ kind: 'text', value: text, text });

/** Words whose digits are not read as numbers, as an origin that names a count whose quality is not exact: "≥ 12" is never placed by the number 12. */
export const wordsKey = (text: string): SortKey => ({ kind: 'text', value: text, text, literal: true });

/** A number, a JavaScript number or decimal text of any length; only an exact number is ever given one. */
export const numberKey = (value: number | string, text: string): SortKey => ({ kind: 'number', value, text });

/** An instant in milliseconds since the epoch, as a relationship's observed time is held. */
export const instantKey = (milliseconds: number, text: string): SortKey => ({ kind: 'number', value: milliseconds, text });

/** A loaded value ordered as the column's kind, with the text the table shows for it. */
export const valueKey = (kind: FilterKind, value: unknown, text: string): SortKey => ({ kind, value, text });

/** Several values compared one after another, as the key properties of a row; no values at all, as a type with no key properties, is an empty cell. */
export const partsKey = (parts: readonly SortKey[]): SortKey => (parts.length === 0 ? { blank: 'empty' } : { parts });

// case is ignored and digits are read as numbers, so "AC-2" stands before "AC-10"; the exact text decides between two that read the same
const COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const LITERAL_COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: false });

const sign = (value: number): -1 | 0 | 1 => (value < 0 ? -1 : value > 0 ? 1 : 0);
const order = <T extends bigint | string>(left: T, right: T): -1 | 0 | 1 => (left < right ? -1 : left > right ? 1 : 0);

const compareText = (left: string, right: string, literal = false): -1 | 0 | 1 => sign((literal ? LITERAL_COLLATOR : COLLATOR).compare(left, right)) || order(left, right);

/** How two values of one kind compare, or nothing when either cannot be read as that kind. */
function compareOfKind(kind: FilterKind, left: unknown, right: unknown): -1 | 0 | 1 | undefined {
  switch (kind) {
    case 'text':
      return typeof left === 'string' && typeof right === 'string' ? compareText(left, right) : undefined;
    case 'number':
      return compareNumbers(left, right);
    case 'boolean':
      return typeof left === 'boolean' && typeof right === 'boolean' ? (left === right ? 0 : left ? 1 : -1) : undefined;
    default: {
      if (typeof left !== 'string' || typeof right !== 'string') return undefined;
      const a = momentKey(kind, left);
      const b = momentKey(kind, right);
      if (a === undefined || b === undefined) return undefined;
      return typeof a === 'bigint' && typeof b === 'bigint' ? order(a, b) : typeof a === 'string' && typeof b === 'string' ? order(a, b) : undefined;
    }
  }
}

/** Whether a value key can be read as its kind; one that cannot is ordered by its shown text after those that can. */
function readable(key: { readonly kind: FilterKind; readonly value: unknown }): boolean {
  return compareOfKind(key.kind, key.value, key.value) !== undefined;
}

const isBlank = (key: SortKey): key is { readonly blank: Blank } => 'blank' in key;

/** The blank a key of several parts stands as: its first part's, when every part is blank. */
function blankOf(key: SortKey): Blank | undefined {
  if (isBlank(key)) return key.blank;
  if ('parts' in key) {
    const [first] = key.parts;
    return first !== undefined && key.parts.every((part) => blankOf(part) !== undefined) ? blankOf(first) : undefined;
  }
  return undefined;
}

/** How two keys that hold values compare: `flip` is -1 for a descending column. Only the values turn with the direction: a value that cannot be read as its kind, and a blank or missing part of a key of several, stay after the values either way. */
function compareValues(left: SortKey, right: SortKey, flip: 1 | -1): number {
  if ('parts' in left || 'parts' in right) {
    const a = 'parts' in left ? left.parts : [left];
    const b = 'parts' in right ? right.parts : [right];
    for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
      const x = a[at];
      const y = b[at];
      // a key with fewer parts, as a type with fewer key properties, is empty where it has none
      const step = compareCells(x ?? EMPTY_PART, y ?? EMPTY_PART, flip);
      if (step !== 0) return step;
    }
    return 0;
  }
  if (isBlank(left) || isBlank(right) || isCutKey(left) || isCutKey(right)) return 0;
  const readLeft = readable(left);
  const readRight = readable(right);
  if (readLeft !== readRight) return readLeft ? -1 : 1;
  if (left.literal === true || right.literal === true) return flip * compareText(left.text, right.text, true);
  const byKind = left.kind === right.kind && readLeft ? compareOfKind(left.kind, left.value, right.value) : undefined;
  return flip * (byKind ?? compareText(left.text, right.text));
}

/** How two cells compare: values first, in the column's direction, then the blanks in the order of BLANKS whichever the direction. */
function compareCells(left: SortKey, right: SortKey, flip: 1 | -1): number {
  if (isCutKey(left) || isCutKey(right)) {
    // values, then the cut values, then the blanks; two cut values are never ordered by what was kept of them
    const rank = (key: SortKey): number => (isCutKey(key) ? 1 : blankOf(key) === undefined ? 0 : 2);
    return sign(rank(left) - rank(right));
  }
  const a = blankOf(left);
  const b = blankOf(right);
  if (a !== undefined || b !== undefined) {
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    return sign(BLANKS.indexOf(a) - BLANKS.indexOf(b));
  }
  return compareValues(left, right, flip);
}

/**
 * The rows in the order of one column: its values ascending or descending, then its blank cells after them in either direction, each blank kind together; rows that compare equal keep the order they came in.
 * Each row's key is read once.
 */
export function sortRows<Row>(rows: readonly Row[], keyOf: (row: Row) => SortKey, direction: SortDirection): readonly Row[] {
  const keyed = rows.map((row, at) => {
    const key = keyOf(row);
    return { row, at, key };
  });
  const flip = direction === 'descending' ? -1 : 1;
  keyed.sort((left, right) => compareCells(left.key, right.key, flip) || left.at - right.at);
  return keyed.map((entry) => entry.row);
}

/**
 * The kind a property column is ordered as, by the same reading as its right alignment (`isNumericColumn`), so a column aligned as numbers always sorts as numbers: the kind the listing types declare when they declare one and agree (a declared kind of `unknown` counts as none), else the one data class of every loaded value that is not masked, else words.
 */
export function propertySortKind(declared: readonly (string | undefined)[], properties: readonly (GraphProperty | undefined)[]): FilterKind {
  const kinds = new Set(declared.filter((kind) => kind !== undefined && kind !== 'unknown'));
  if (kinds.size > 0) {
    const [only] = [...kinds];
    return kinds.size === 1 && isFilterKind(only) ? only : 'text';
  }
  const classes = new Set(properties.filter((property) => property !== undefined && !property.masked && property.value !== undefined && property.value !== null).map((property) => property?.dataClass));
  const [only] = [...classes];
  return classes.size === 1 && isFilterKind(only) ? only : 'text';
}

const FILTER_KIND_SET: ReadonlySet<string> = new Set(FILTER_KINDS);
const isFilterKind = (value: unknown): value is FilterKind => typeof value === 'string' && FILTER_KIND_SET.has(value);

/** The rows in the order of the tab's sort, by the sorted column's key; the loaded order when there is no sort or the column does not sort. */
export function sortedRows<Row>(rows: readonly Row[], columns: readonly { readonly id: string; readonly sortKey?: ((row: Row) => SortKey) | undefined }[], sort: TableSort | undefined): readonly Row[] {
  const keyOf = sort === undefined ? undefined : columns.find((column) => column.id === sort.column)?.sortKey;
  return sort === undefined || keyOf === undefined ? rows : sortRows(rows, keyOf, sort.direction);
}

/** The sort a press on a column's heading leads to: ascending first, then descending, then none; another column's sort is replaced. */
export function nextSort(current: TableSort | undefined, column: string, name: string): TableSort | undefined {
  if (current?.column !== column) return { column, direction: 'ascending', name };
  return current.direction === 'ascending' ? { column, direction: 'descending', name } : undefined;
}
