// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
/** Everything the web app is built from: its own sources and page, and the sources of the contracts, whose text both sides show. */
const BUILT_FROM = ['apps/web/src', 'packages/contracts/src'];
const PAGE = 'apps/web/index.html';
/** The database a person runs has editions of its own, and `enterprise` is a value of the edition the API answers with, in the two forms the code writes it. */
const ALLOWED = /Neo4j Enterprise|edition: 'enterprise'|\['community', 'enterprise'\]/g;

const isRead = (path: string): boolean => /\.(?:ts|tsx|css|html)$/u.test(path) && !/\.test\.tsx?$/u.test(path);

const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)]));

/** Block comments and comments on a line of their own: nobody using the app reads them. */
const COMMENTS = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu;

const holdsTheWord = (text: string): boolean => /enterprise/iu.test(text.replace(COMMENTS, '').replace(ALLOWED, ''));

describe('the text of the app', () => {
  const read = [join(ROOT, PAGE), ...BUILT_FROM.flatMap((path) => files(join(ROOT, path))).filter(isRead)];

  it('names no edition of the product', () => {
    expect(read.length).toBeGreaterThan(100);
    expect(read.filter((file) => holdsTheWord(readFileSync(file, 'utf8'))).map((file) => relative(ROOT, file))).toEqual([]);
  });

  it('is judged by a rule that finds the word in a sentence, in a name and in any case', () => {
    for (const text of ["'Talk to us about Enterprise'", '<p>Enterprise</p>', "'enterprise edition'", '.sources-enterprise {', "label: 'enterprise'", "<span>{'enterprise'}</span>"]) expect(holdsTheWord(text)).toBe(true);
    for (const text of ["edition: 'enterprise'", "z.enum(['community', 'enterprise'])", 'a Neo4j Enterprise server', '/* the enterprise code */', '  // the enterprise code']) expect(holdsTheWord(text)).toBe(false);
  });
});
