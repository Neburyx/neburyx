import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const readmeText = readFileSync(resolve(here, '../README.md'), 'utf8');

interface Named {
  readonly file: string;
  readonly title: string;
}

export function namedTestsOf(text: string): Named[] {
  return text
    .split('\n')
    .map((line) => /^\| .* \| `([^`]+)` \| (.+) \|$/.exec(line))
    .flatMap((match) => (match === null || match[1] === undefined || match[2] === undefined ? [] : [{ file: match[1], title: match[2] }]));
}

const DECLARES_A_TEST = /^\s*(for \(.*\) )?(it|test)(\.fails|\.each\(.*\))?\(/;

/** The named tests whose words are not in a line that opens a test of their file; a comment, a group name or a skipped test does not count. */
export function missingTests(named: readonly Named[], read: (file: string) => string): Named[] {
  return named.filter(({ file, title }) => !read(file).split('\n').some((line) => DECLARES_A_TEST.test(line) && line.includes(title)));
}

const PLAN_ID = String.raw`\b(EP|F|B|OD|Q)-(\d+|[a-z])\b`;
const COVERAGE_TAG = String.raw`\b(S\d[a-z]?\d?|DW\d|R\d|X\d)\b`;
const PRIVATE_REPOSITORY = ['neburyx', 'internal'].join('-');
const PRIVATE_IDENTIFIER = new RegExp([PLAN_ID, COVERAGE_TAG, PRIVATE_REPOSITORY].join('|'));

/** The first private identifier or coverage tag in a text, or undefined. */
export function privateIdentifierIn(text: string): string | undefined {
  return PRIVATE_IDENTIFIER.exec(text)?.[0];
}

describe('the named tests of the README', () => {
  const read = (file: string) => readFileSync(resolve(here, '..', file), 'utf8');

  it('lists the tests, each in a file that exists, with the words of the title of a test the file declares', () => {
    const named = namedTestsOf(readmeText.slice(readmeText.indexOf('## Named tests')));
    expect(named.length).toBeGreaterThan(5);
    expect(missingTests(named, read)).toEqual([]);
  });

  it('reports a name that is not in its file, a name that only a comment or a group holds, and a skipped test', () => {
    const files: Record<string, string> = { 'a.test.ts': "// words in a comment\ndescribe('words in a group', () => {\n  it('has other words', () => {});\n  it.skip('is skipped', () => {});\n});\n" };
    const rows = ['has other words', 'words in a comment', 'words in a group', 'not there at all', 'is skipped'].map((title) => ({ file: 'a.test.ts', title }));
    expect(missingTests(rows, (file) => files[file] ?? '').map((row) => row.title)).toEqual(['words in a comment', 'words in a group', 'not there at all', 'is skipped']);
  });

  it('holds no private identifier or coverage tag, and finds one when it is there', () => {
    expect(privateIdentifierIn(readmeText)).toBeUndefined();
    const samples = [['EP', '17.12'], ['F', '28'], ['B', '018'], ['OD', '06'], ['Q', '33'], ['Q', 'b']].map(([prefix, number]) => `see ${prefix ?? ''}-${number ?? ''}`);
    for (const tag of ['S1a', 'DW3', 'R1', 'X2']) samples.push(`the ${tag} row`);
    samples.push(`in ${PRIVATE_REPOSITORY}`);
    for (const text of samples) expect(privateIdentifierIn(text), text).toBeDefined();
  });
});
