import { beforeAll, describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { ALLOWLIST } from './allowlist.js';
import { scanDomainWords, unusedAllowances, withoutAllowedWords } from './check.js';
import { formatWordViolations, type WordViolation } from './violations.js';

// One pass over the product directories serves both tests.

let scanned: WordViolation[] = [];

beforeAll(() => {
  scanned = scanDomainWords(repoRoot);
});

describe('the repository', () => {
  it('holds no pack identifier as a string literal in the product directories', () => {
    expect(formatWordViolations(withoutAllowedWords(scanned, ALLOWLIST))).toBe('');
  });

  it('holds only allowlisted words that the scanned code still uses as a string literal, in each file an entry names, so an entry nothing uses has to go', () => {
    expect(unusedAllowances(scanned, ALLOWLIST)).toEqual([]);
  });
});
