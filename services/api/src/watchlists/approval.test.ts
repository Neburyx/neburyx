import { describe, expect, it } from 'vitest';
import { parseApproval } from './approval.js';
import { WatchlistError } from './error.js';
import { MAX_APPROVED_LISTS } from './limits.js';

const SHA = 'a'.repeat(64);
const entry = (file: string, sha256 = SHA): string => `  - file: ${file}\n    sha256: ${sha256}\n`;
const refusal = (text: string): WatchlistError => {
  try {
    parseApproval(text);
  } catch (error) {
    if (error instanceof WatchlistError) return error;
    throw error;
  }
  throw new Error('the approval was accepted');
};

describe('the approval file', () => {
  it('is refused when it is not valid YAML, naming a line', () => {
    const error = refusal('lists: [\n  - file: a.json\n');
    expect(error.code).toBe('invalid-approval');
    expect(error.message).toMatch(/approved-lists\.yaml is not valid YAML \(line \d+\)/);
  });

  it.each([
    ['an alias', `lists:\n${entry('&one a.json')}${'  - *one\n'}`],
    ['a document that is not a map', '- a.json\n'],
    ['an unknown key', `lists:\n${entry('a.json')}extra: 1\n`],
    ['an entry with an unknown key', `lists:\n${entry('a.json')}    note: x\n`],
  ])('is refused for %s as invalid, with no content of any list', (_label, text) => {
    expect(refusal(text).code).toBe('invalid-approval');
  });

  it.each([
    ['a missing checksum', 'lists:\n  - file: a.json\n'],
    ['an uppercase checksum', `lists:\n${entry('a.json', 'A'.repeat(64))}`],
    ['a short checksum', `lists:\n${entry('a.json', 'ab12')}`],
    ['an empty file name', `lists:\n${entry("''")}`],
  ])('is refused for %s, naming the entry', (_label, text) => {
    const error = refusal(text);
    expect(error.code).toBe('invalid-approval');
    expect(error.message).toContain('entry 1');
  });

  it.each(['../a.json', 'sub/a.json', 'sub\\a.json', '..', '.'])('is refused for the file name %s, naming the entry', (file) => {
    const error = refusal(`lists:\n${entry('ok.json')}${entry(JSON.stringify(file))}`);
    expect(error.code).toBe('invalid-file-name');
    expect(error.message).toContain('entry 2');
  });

  it('is refused for an entry that repeats a file, naming the entry', () => {
    const error = refusal(`lists:\n${entry('a.json')}${entry('b.json')}${entry('a.json')}`);
    expect(error.code).toBe('duplicate-approval');
    expect(error.message).toContain('entry 3');
  });

  it('is refused for more lists than the maximum, and accepts exactly the maximum', () => {
    const names = Array.from({ length: MAX_APPROVED_LISTS + 1 }, (_value, index) => `l${index}.json`);
    const error = refusal(`lists:\n${names.map((name) => entry(name)).join('')}`);
    expect(error.code).toBe('too-many-lists');
    expect(parseApproval(`lists:\n${names.slice(0, MAX_APPROVED_LISTS).map((name) => entry(name)).join('')}`)).toHaveLength(MAX_APPROVED_LISTS);
  });

  it('reads the file name and checksum of each entry in order, and an empty list', () => {
    expect(parseApproval(`lists:\n${entry('b.json', 'b'.repeat(64))}${entry('a.json')}`)).toEqual([{ file: 'b.json', sha256: 'b'.repeat(64) }, { file: 'a.json', sha256: SHA }]);
    expect(parseApproval('lists: []\n')).toEqual([]);
  });
});
