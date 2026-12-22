import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkCursorSigners, checkCursorVersion, CURSOR_SCAN_ROOTS } from './cursor-version.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const PATH = 'services/api/src/graph/a.ts';
const reported = (text: string, path = PATH) => checkCursorVersion([{ path, text }]);

describe('the version a list cursor is bound to', () => {
  it.each([
    ['no version', "const binding = { source, sort: 'newest', filterHash: hash, target: URL };"],
    ['the Community constant', 'const binding = { policyVersion: COMMUNITY_POLICY_VERSION, filterHash: hash, target: URL };'],
    ['a written value', "const binding = { version: 'none', filterHash: hash, target: URL };"],
    ['a spread that only may carry it', 'const bound = { ...binding, filterHash: hash, target: URL };'],
  ])('reports a binding with %s, naming the file and the line', (_name, text) => {
    expect(reported(`\n${text}`)).toMatchObject([{ rule: 'cursor-version', file: PATH, line: 2 }]);
    expect(reported(text, 'ee/evidence/src/a.ts')).toHaveLength(1);
  });

  it.each([
    ['a version it was given', 'const binding = { policyVersion, filterHash: hash, target: URL };'],
    ['the version of a decision', 'const binding = { version: decision.policyVersion, filterHash: hash, target: URL };'],
    ['a version beside a spread', 'const bound = { ...binding, policyVersion, filterHash: hash, target: URL };'],
  ])('accepts a binding with %s', (_name, text) => {
    expect(reported(text)).toEqual([]);
  });

  it('does not report tests', () => {
    expect(reported('const binding = { filterHash: hash, target: URL };', 'services/api/src/graph/a.test.ts')).toEqual([]);
  });
});

describe('the files that sign with the application\'s key', () => {
  const signs = [{ path: PATH, text: 'const cursor = request.signText(payload);' }];

  it('reports a new one until it says what it signs, and an entry no file answers to', () => {
    expect(checkCursorSigners(signs, {})).toMatchObject([{ rule: 'cursor-version', file: PATH }]);
    expect(checkCursorSigners(signs, { [PATH]: 'a cursor bound to the version' })).toEqual([]);
    expect(checkCursorSigners([], { [PATH]: 'a cursor' })).toMatchObject([{ specifier: PATH }]);
  });
});

describe('the repository', () => {
  it('binds every list cursor to a version, and says of every signer what it signs', () => {
    const files = loadTree(repoRoot, { include: CURSOR_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    expect(formatViolations([...checkCursorVersion(files), ...checkCursorSigners(files)])).toBe('');
  });
});
