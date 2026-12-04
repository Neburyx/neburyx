import { AMOUNT_PATTERN, UNIT_PATTERN, isValidInstant, propertyValueSchema, type PropertyValue } from '@neburyx-kit/contracts';
import type { GraphProperty } from '@neburyx/contracts';

/** A property as the gate returns it, with the label a read gives a text it cut to a limit (the limit in UTF-8 bytes). The gate cuts none today; the projection keeps the label when a read gives one, so a cut text is never taken for the whole. */
export type SourceProperty = GraphProperty & { readonly truncated?: { readonly limit: number } };

/** A gate element whose properties may carry the label. */
export type WithCut<T extends { readonly properties: readonly GraphProperty[] }> = Omit<T, 'properties'> & { readonly properties: readonly SourceProperty[] };

const utf8 = new TextEncoder();

const textOf = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return undefined;
};

const FREE_TEXT_CLASSES: readonly string[] = ['text', 'other'];
const TEXT_CARRYING_CLASSES: readonly string[] = ['time', 'localTime', 'duration', 'point', 'list'];

/**
 * A property value as the library states it. A masked value keeps its key and carries nothing. A value that its own class cannot take (a number not in canonical form, a date that names no day, a class with no counterpart) is
 * `unavailable`, never guessed and never re-read as another class: it carries nothing, so it is never equal to anything.
 */
export function valueOf(property: SourceProperty): PropertyValue {
  if (property.masked) return { key: property.key, state: 'masked' };
  const unavailable: PropertyValue = { key: property.key, state: 'unavailable' };
  if (property.value === undefined || property.value === null) return unavailable;
  const { dataClass } = property;
  if (!FREE_TEXT_CLASSES.includes(dataClass) && !TEXT_CARRYING_CLASSES.includes(dataClass) && !['number', 'boolean', 'date', 'dateTime', 'localDateTime'].includes(dataClass)) return unavailable;
  if (dataClass === 'text' && typeof property.value !== 'string') return unavailable;
  const text = textOf(property.value);
  if (text === undefined) return unavailable;
  const { truncated } = property;
  if (truncated !== undefined && utf8.encode(text).length > truncated.limit) return { key: property.key, state: 'unavailable', truncated };
  const parsed = propertyValueSchema.safeParse({ key: property.key, state: 'present', dataClass, text, ...(truncated === undefined ? {} : { truncated }) });
  if (!parsed.success) return unavailable;
  const value = parsed.data;
  if ((value.state === 'present' && (value.dataClass === 'date' || value.dataClass === 'dateTime' || value.dataClass === 'localDateTime')) && !isValidInstantOrDate(value)) return unavailable;
  return value;
}

function isValidInstantOrDate(value: PropertyValue & { state: 'present' }): boolean {
  if (value.dataClass === 'dateTime') return isValidInstant(value.text);
  if (value.dataClass === 'date') return isValidInstant(`${value.text}T00:00:00Z`);
  return isValidInstant(`${value.text}Z`);
}

/** An amount can be formed from a present number in canonical, non-negative form; anything else has none. */
export function amountOf(value: PropertyValue | undefined, unit: string | undefined): { readonly value: string; readonly unit: string } | undefined {
  if (value === undefined || value.state !== 'present' || value.dataClass !== 'number') return undefined;
  if (unit === undefined || !new RegExp(UNIT_PATTERN).test(unit) || !new RegExp(AMOUNT_PATTERN).test(value.text)) return undefined;
  return { value: value.text, unit };
}

/** A time can be read from a present instant only. */
export const instantOf = (value: PropertyValue | undefined): string | undefined => (value !== undefined && value.state === 'present' && value.dataClass === 'dateTime' ? value.text : undefined);

/** The same value under another key. */
export const rekey = (value: PropertyValue, key: string): PropertyValue => ({ ...value, key });
