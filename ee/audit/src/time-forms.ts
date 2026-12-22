const MICROS_PER_SECOND = 1_000_000n;
/** The first instant that can be written as a four-digit year, 0001-01-01, and the first that cannot, year 10000. */
export const MIN_TIME_MICROS = -62_135_596_800_000_000n;
export const MAX_TIME_MICROS = 253_402_300_800_000_000n;
const TIME_FORM = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z)?$/u;
const FRACTION_DIGITS = 6;

/**
 * Reads `YYYY-MM-DD` (midnight UTC) or `YYYY-MM-DDTHH:MM:SS[.ffffff]Z` as microseconds since the epoch.
 * Anything else, a date that does not exist and a year outside 0001 to 9999 is `undefined`.
 */
export function microsOfTimeForm(text: string): bigint | undefined {
  const parts = TIME_FORM.exec(text);
  if (parts === null) return undefined;
  const [, year, month, day, hour = '00', minute = '00', second = '00', fraction = ''] = parts;
  const stamp = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const milliseconds = Date.parse(stamp);
  if (Number.isNaN(milliseconds) || new Date(milliseconds).toISOString() !== stamp) return undefined;
  const micros = BigInt(milliseconds / 1000) * MICROS_PER_SECOND + BigInt(fraction.padEnd(FRACTION_DIGITS, '0'));
  return micros >= MIN_TIME_MICROS && micros < MAX_TIME_MICROS ? micros : undefined;
}
