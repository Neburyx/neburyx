import { cutLabel, leftOutLabel } from '../cut/cut-label.js';
import { canonicalNumberText, momentKey, type FilterKind, type GraphProperty } from '@neburyx/contracts';
import { COLUMN_COPY } from './column-copy.js';
import { groupedNumber } from './number-format.js';
import type { PropertyCell } from './property-cells.js';

/** Why a row has no value to be grouped by. The blank groups follow the named ones in this order. */
const GROUP_BLANKS = ['empty', 'unavailable', 'notMapped'] as const;
type GroupBlank = (typeof GROUP_BLANKS)[number];

/** Where one row goes: a group named by its value, under a key that tells equal values apart from different ones, or a blank group. */
export type GroupCell = { readonly kind: 'value'; readonly key: string; readonly name: string } | { readonly kind: 'blank'; readonly blank: GroupBlank };

export interface RowGroup<Row> {
  /** Unique among the groups of one grouping, and never the key of an item. */
  readonly key: string;
  readonly name: string;
  /** Set for a group of rows with no value; its name is the word the cells show. */
  readonly blank?: GroupBlank;
  readonly rows: readonly Row[];
}

const BLANK_NAMES: Readonly<Record<GroupBlank, string>> = { empty: COLUMN_COPY.empty, unavailable: COLUMN_COPY.unavailable, notMapped: COLUMN_COPY.notMapped };

/**
 * The rows split into groups, each row in exactly one: the named groups in the order their first row stands in `rows`, so a sort orders the groups too, then the blank
 * groups in the order empty, unavailable, not mapped. Rows keep their order inside a group.
 */
export function groupRows<Row>(rows: readonly Row[], cellOf: (row: Row) => GroupCell): readonly RowGroup<Row>[] {
  const named = new Map<string, { name: string; rows: Row[] }>();
  const blanks = new Map<GroupBlank, Row[]>();
  for (const row of rows) {
    const cell = cellOf(row);
    if (cell.kind === 'blank') {
      const held = blanks.get(cell.blank) ?? [];
      held.push(row);
      blanks.set(cell.blank, held);
      continue;
    }
    const held = named.get(cell.key);
    if (held === undefined) named.set(cell.key, { name: cell.name, rows: [row] });
    else held.rows.push(row);
  }
  const groups: RowGroup<Row>[] = [...named].map(([key, group]) => ({ key: `group:value:${key}`, name: group.name, rows: group.rows }));
  for (const blank of GROUP_BLANKS) {
    const held = blanks.get(blank);
    if (held !== undefined) groups.push({ key: `group:blank:${blank}`, name: BLANK_NAMES[blank], blank, rows: held });
  }
  return groups;
}

/** The group of a row by its type (or a relationship's type): the type's identity, named by its shown name. */
export const typeGroupCell = (identity: string, name: string): GroupCell => ({ kind: 'value', key: `type:${identity}`, name });

/**
 * The group of a row by a property's value, read as the column's kind: numbers by their one canonical decimal text (1, 1.0 and 1.00 together), named as the first row's cell
 * writes it, with separators only for an amount (a number column with an agreed unit, as the cells write it); moments by instant, named by the first row's text; booleans by true and false; words by exact text. A value that cannot be read as the kind is
 * grouped by its words. The words "empty", "unavailable" and "not mapped" are blank groups. A masked value is never grouped by: a column holding one offers no grouping.
 */
export function propertyGroupCell(cell: PropertyCell, property: GraphProperty | undefined, kind: FilterKind, amount = false, row?: { readonly item: string; readonly id: string | undefined }): GroupCell {
  // a cut or left-out value is its own group: two kept starts that read the same are not the same value, and a start is not the whole
  if (cell.kind === 'value' && cell.value.cut !== undefined && !cell.value.masked) {
    const label = cell.value.leftOut === true ? leftOutLabel(cell.value.cut) : cutLabel(cell.value.cut);
    return { kind: 'value', key: `cut:${row?.item ?? cell.value.text}`, name: row?.id === undefined ? label : `${label} (${row.id})` };
  }
  if (cell.kind === 'word') return { kind: 'blank', blank: cell.text === COLUMN_COPY.notMapped ? 'notMapped' : cell.text === COLUMN_COPY.unavailable ? 'unavailable' : 'empty' };
  if (cell.value.masked || property === undefined) throw new Error('MASKED_VALUE_GROUPED');
  const words: GroupCell = { kind: 'value', key: `text:${cell.value.text}`, name: cell.value.text };
  const { value } = property;
  switch (kind) {
    case 'number': {
      const text = canonicalNumberText(value);
      return text === undefined ? words : { kind: 'value', key: `number:${text}`, name: amount ? (groupedNumber(value) ?? cell.value.text) : cell.value.text };
    }
    case 'boolean':
      return typeof value === 'boolean' ? { kind: 'value', key: `boolean:${String(value)}`, name: cell.value.text } : words;
    case 'text':
      return typeof value === 'string' ? { kind: 'value', key: `text:${value}`, name: cell.value.text } : words;
    default: {
      const moment = typeof value === 'string' ? momentKey(kind, value) : undefined;
      return moment === undefined ? words : { kind: 'value', key: `moment:${String(moment)}`, name: cell.value.text };
    }
  }
}
