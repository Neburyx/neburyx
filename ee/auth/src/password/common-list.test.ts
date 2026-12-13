import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { looksPersonal, shippedEntries } from './common-list.js';

// every value here is made up; the domains are the reserved example ones
describe('what never enters the shipped list', () => {
  it.each([
    'someone@example.com',
    '++++++@example.ru',
    '@mail.example.org',
    'www.a-persons-page.example',
    'a_persons_name.ru',
    'htt//members.example.net/',
    '8-4719326058',
    '+1 (415) 926-0738',
    '84719326058a',
    'kirill.84719326058',
    '$hex[687474703a2f2f]',
  ])('%s', (entry) => {
    expect(looksPersonal(entry)).toBe(true);
  });

  it.each([
    'password@123',
    'p@ssword12345',
    '123456789012',
    '1234567891011',
    '000000000000',
    '111222333444',
    '123123123123',
    '159753159753',
    '010203040506',
    '102030405060',
    '159753852456',
    'qwerty1234567890',
    'password123456789',
    '12345678901234567890',
    'mr.anderson99',
  ])('and %s stays', (entry) => {
    expect(looksPersonal(entry)).toBe(false);
  });
});

describe('the shipped form of a source list', () => {
  it('is normalized, long enough, without personal shapes or repeats, in the order of the source', () => {
    const source = 'Zebra-Crossing-Now\r\nshort\nsomeone@example.com\ncafé-au-lait-cup\nzebra-crossing-now\n';

    expect(shippedEntries(source)).toEqual(['zebra-crossing-now', 'café-au-lait-cup']);
  });
});

describe('the shipped list', () => {
  const text = readFileSync(new URL('../../data/common-passwords.txt', import.meta.url), 'utf8');
  const lines = text.split('\n').filter((line) => line !== '');

  it('is what the build step makes: it changes nothing more', () => {
    expect(shippedEntries(text)).toEqual(lines);
  });

  it('holds no address and no telephone-shaped entry', () => {
    expect(lines.filter((line) => /@[^@]*\./.test(line))).toEqual([]);
    expect(lines.filter(looksPersonal)).toEqual([]);
    expect(lines.filter((line) => /^\+|\d[\s()-]+\d{3}/.test(line))).toEqual([]);
  });
});
