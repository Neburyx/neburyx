import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { missingTests, namedTestsOf, PRIVATE_REPOSITORY, privateIdentifierIn } from './testing/readme-table.js';

const here = dirname(fileURLToPath(import.meta.url));
const readmeText = readFileSync(resolve(here, '../README.md'), 'utf8');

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
    for (const tag of [['S', '1a'], ['DW', '3'], ['R', '1'], ['X', '2']].map((parts) => parts.join(''))) samples.push(`the ${tag} row`);
    samples.push(`in ${PRIVATE_REPOSITORY}`);
    for (const text of samples) expect(privateIdentifierIn(text), text).toBeDefined();
  });
});
