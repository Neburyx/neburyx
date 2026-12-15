import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { ALLOWLIST, type AllowlistEntry } from './allowlist.js';
import { checkDomainWords, scanDomainWords, unusedAllowances } from './check.js';
import { makeRoot, packText } from './fixtures.js';
import { readIdentifiers } from './packs.js';

describe('the allowlist', () => {
  it('gives every entry a word and a written reason, and lists no word twice', () => {
    for (const entry of ALLOWLIST) {
      expect(entry.word).toMatch(/^\S+$/);
      expect(entry.reason.trim().length).toBeGreaterThan(10);
    }
    expect(new Set(ALLOWLIST.map((entry) => entry.word)).size).toBe(ALLOWLIST.length);
  });

  it('holds only words that are identifiers of a shipped pack', () => {
    const identifiers = new Set(readIdentifiers(repoRoot).map((identifier) => identifier.name));
    expect(ALLOWLIST.filter((entry) => !identifiers.has(entry.word)).map((entry) => entry.word)).toEqual([]);
  });
});

describe('an allowlisted word', () => {
  const files = {
    'domain-packs/sample/neburyx.yaml': packText([['widget', 'Widget']], ['MADE_BY']),
    'services/api/src/a.ts': "export const kind = ['widget', 'MADE_BY'];\n",
  };

  it('is not reported, and is reported again once it is off the list', () => {
    const root = makeRoot(files);
    const entry = { word: 'widget', reason: 'a word the product itself uses' };
    expect(checkDomainWords(root, [entry]).map((violation) => violation.word)).toEqual(['MADE_BY']);
    expect(checkDomainWords(root, []).map((violation) => violation.word)).toEqual(['widget', 'MADE_BY']);
  });
});

describe('a word allowed only in named files', () => {
  const NAMED = 'apps/web/src/copy.ts';
  const literal = "export const label = 'Widget';\n";
  const entry: AllowlistEntry = { word: 'Widget', reason: 'a word the product itself uses', paths: [NAMED] };
  const rootWith = (files: Readonly<Record<string, string>>) => makeRoot({ 'domain-packs/sample/neburyx.yaml': packText([['widget', 'Widget']]), ...files });

  it('is not reported there, and is reported in every other scanned file, the enterprise code included', () => {
    const root = rootWith({ [NAMED]: literal, 'apps/web/src/other.ts': literal, 'ee/ask/src/a.ts': literal });
    expect(checkDomainWords(root, [entry]).map((violation) => violation.file)).toEqual(['apps/web/src/other.ts', 'ee/ask/src/a.ts']);
  });

  it('is an unused entry for a named file that no longer holds the word or no longer exists, whatever other files hold', () => {
    const root = rootWith({ [NAMED]: literal, 'apps/web/src/other.ts': literal });
    const scanned = scanDomainWords(root);
    expect(unusedAllowances(scanned, [entry])).toEqual([]);
    expect(unusedAllowances(scanned, [{ ...entry, paths: [NAMED, 'apps/web/src/gone.ts'] }])).toEqual(['Widget in apps/web/src/gone.ts']);
    expect(unusedAllowances(scanned, [{ ...entry, word: 'widget', paths: undefined }])).toEqual(['widget']);
  });
});
