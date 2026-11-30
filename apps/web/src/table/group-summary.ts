import { canonicalNumberText, compareNumbers, DECIMAL_TEXT } from '@neburyx/contracts';
import { formatNumber } from '../workspace/scope-text.js';
import { groupedNumber } from './number-format.js';

/** What one row of a group holds in a summarised column: a value, or why there is none. A masked column is never summarised, so no cell here is masked. */
export type SummaryCell = { readonly kind: 'value'; readonly value: unknown } | { readonly kind: 'empty' | 'unavailable' | 'notMapped' };

/** A shown numeric column as a group row summarises it: its name without the unit, and the unit every listing type agrees on, when they do. */
export interface SummaryColumn {
  readonly name: string;
  readonly unit: string | undefined;
}

/** A value read exactly as decimal text, with the fraction places it arrived with; nothing when it cannot be read exactly. */
interface Exact {
  readonly text: string;
  readonly places: number;
}

/**
 * A value read exactly: decimal text as it arrives, or a JavaScript number through its one decimal text. A JavaScript number with an integer value beyond ±(2^53 − 1) may
 * already have lost digits, and "NaN" or "Infinity" is no number, so neither is read.
 */
function exactOf(value: unknown): Exact | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) return undefined;
  const text = typeof value === 'string' && DECIMAL_TEXT.test(value) ? value.replace(/^\+/, '') : canonicalNumberText(value);
  if (text === undefined) return undefined;
  return { text, places: text.split('.')[1]?.length ?? 0 };
}

/** The value as an integer count of units of 10^-places. */
function scaled(exact: Exact, places: number): bigint {
  const [whole = '0', fraction = ''] = exact.text.replace(/^-/, '').split('.');
  const digits = BigInt(`${whole}${fraction.padEnd(places, '0')}`);
  return exact.text.startsWith('-') ? -digits : digits;
}

/** An integer count of units of 10^-places as decimal text with that many places. */
function decimalText(units: bigint, places: number): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  const fraction = digits.slice(digits.length - places);
  return `${negative ? '-' : ''}${whole}${places > 0 ? `.${fraction}` : ''}`;
}

/** The exact sum, written with separators to the largest fraction length among the values; nothing when a value cannot be read exactly. */
function exactSum(values: readonly unknown[]): string | undefined {
  const read = values.map(exactOf);
  if (read.some((exact) => exact === undefined)) return undefined;
  const exact = read.filter((entry): entry is Exact => entry !== undefined);
  const places = Math.max(0, ...exact.map((entry) => entry.places));
  const total = exact.reduce((sum, entry) => sum + scaled(entry, places), 0n);
  return groupedNumber(decimalText(total, places));
}

/** The smallest or the largest value, written as its cell writes it. */
function extreme(values: readonly unknown[], larger: boolean): string {
  const [first, ...rest] = values;
  const found = rest.reduce((best, value) => ((compareNumbers(value, best) ?? 0) * (larger ? 1 : -1) > 0 ? value : best), first);
  return groupedNumber(found) ?? String(found);
}

const rowsWord = (count: number): string => (count === 1 ? 'row' : 'rows');
/** "1 of 3 rows has", "2 of 2 rows have", "0 of 1 row has": the verb follows the rows that have one, or the one row there is. */
const hasWord = (some: number, of: number): string => (some === 1 || of === 1 ? 'has' : 'have');

/**
 * The line a group row shows for one column, or nothing when no row of the group maps it. With an agreed unit: the exact sum, minimum and maximum over the rows with a value,
 * "no exact sum" (and no minimum or maximum, which could be false) when a value cannot be read exactly, or "no value to sum"; without one, the count only. Each line says
 * how many of the rows that map the column have a value, and counts each reason for the rest.
 */
export function summaryLine(column: SummaryColumn, cells: readonly SummaryCell[]): string | undefined {
  const mapped = cells.filter((cell) => cell.kind !== 'notMapped');
  if (mapped.length === 0) return undefined;
  const values = mapped.flatMap((cell) => (cell.kind === 'value' ? [cell.value] : []));
  const of = mapped.length;
  const reasons = (['empty', 'unavailable'] as const).flatMap((reason) => {
    const count = mapped.filter((cell) => cell.kind === reason).length;
    return count === 0 ? [] : [`${formatNumber(count)} ${reason}`];
  });
  const counted = (word: string): string => `${formatNumber(values.length)} of ${formatNumber(of)} ${rowsWord(of)} ${hasWord(values.length, of)} ${word}`;
  if (column.unit === undefined) return [`${column.name}: ${counted('a value')}`, ...reasons].join(' · ');
  const label = `${column.name} (${column.unit})`;
  if (values.length === 0) return [`${label}: no value to sum`, counted('one'), ...reasons].join(' · ');
  const sum = exactSum(values);
  const figures = sum === undefined ? ['no exact sum'] : [`sum ${sum}`, `min ${extreme(values, false)}`, `max ${extreme(values, true)}`];
  return [`${label}: ${figures.join(' · ')}`, counted('a value'), ...reasons].join(' · ');
}

/**
 * The lines of one group row: one for each summarised column that a row of the group maps, in the columns' order; when no row maps any of them, one line saying the first
 * is not mapped for these rows. No column, no line.
 */
export function summaryLines(columns: readonly SummaryColumn[], cellsOf: (column: number) => readonly SummaryCell[]): readonly string[] {
  const lines = columns.flatMap((column, at) => {
    const line = summaryLine(column, cellsOf(at));
    return line === undefined ? [] : [line];
  });
  const [first] = columns;
  return lines.length > 0 || first === undefined ? lines : [`${first.name}: not mapped for these rows`];
}

/** The columns a group row summarises: the shown numeric ones, less any the mask rule takes away (a masked value in a listed row, or personal data while the mask is on), which get no line and no count. */
export function summarisedColumns<Column extends { readonly id: string }>(numeric: readonly Column[], masked: ReadonlySet<string>): readonly Column[] {
  return numeric.filter((column) => !masked.has(column.id));
}
