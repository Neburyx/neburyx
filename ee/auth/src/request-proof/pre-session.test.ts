import { describe, expect, it } from 'vitest';
import { createPreSessionValues } from './pre-session.js';

const HOUR = 60 * 60_000;

describe('a pre-session value', () => {
  it('is accepted until it is an hour old, and not from the future', () => {
    let at = 1_000_000;
    const values = createPreSessionValues(() => new Date(at));
    const value = values.issue();

    at += HOUR - 1;
    expect(values.isValid(value)).toBe(true);
    at += 1;
    expect(values.isValid(value)).toBe(false);
    at = 999_999;
    expect(values.isValid(value)).toBe(false);
  });

  it('is refused when altered, of another form, or made before a restart', () => {
    const values = createPreSessionValues(() => new Date(1_000_000));
    const value = values.issue();
    const [nonce = '', issuedAt = '', mac = ''] = value.split('.');
    const other = (text: string) => `${text.startsWith('A') ? 'B' : 'A'}${text.slice(1)}`;

    for (const altered of [`${other(nonce)}.${issuedAt}.${mac}`, `${nonce}.${Number(issuedAt) + 1}.${mac}`, `${nonce}.${issuedAt}.${other(mac)}`, `${value}.x`, `${nonce}.${mac}`, '']) {
      expect(values.isValid(altered)).toBe(false);
    }
    expect(createPreSessionValues(() => new Date(1_000_000)).isValid(value)).toBe(false);
  });

  it('is different each time', () => {
    const values = createPreSessionValues();

    expect(values.issue()).not.toBe(values.issue());
  });
});
