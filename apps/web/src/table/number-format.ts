import { canonicalNumberText, DECIMAL_TEXT, type GraphProperty } from '@neburyx/contracts';
import type { PropertyCell } from './property-cells.js';

/** The integer digits in groups of three, "," between them, as the scope lines write counts. */
const grouped = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * A number with thousands separators, every digit exact, beyond 2^53 too, and no exponent. Decimal text keeps the fraction places it arrives with; a JavaScript number has
 * none it did not carry, so 8740.2 is written "8,740.2" and no place is made up. Anything that is not a finite decimal gives nothing.
 */
export function groupedNumber(value: unknown): string | undefined {
  const text = typeof value === 'string' && DECIMAL_TEXT.test(value) ? value.replace(/^\+/, '') : canonicalNumberText(value);
  if (text === undefined) return undefined;
  const [, sign = '', integer = '', fraction] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text) ?? [];
  return `${sign}${grouped(integer)}${fraction === undefined ? '' : `.${fraction}`}`;
}

/** A property cell of a numeric column whose heading shows a unit, an amount, written with separators; a mask, a word or any other value is left as it is. */
export function amountCell(cell: PropertyCell, property: GraphProperty | undefined): PropertyCell {
  if (cell.kind !== 'value' || cell.value.masked || property === undefined || property.dataClass !== 'number') return cell;
  const text = groupedNumber(property.value);
  return text === undefined ? cell : { kind: 'value', value: { ...cell.value, text } };
}
