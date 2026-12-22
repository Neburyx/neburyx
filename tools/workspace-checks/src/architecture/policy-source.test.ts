import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { checkPolicySource, POLICY_SOURCE_SCAN_ROOTS } from './policy-source.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const API = 'services/api/src';
const reported = (path: string, text: string) => checkPolicySource([{ path, text }]);

describe('who asks the policy about a source', () => {
  it.each([
    ['a call of the source question', 'await deps.policy.authorizeSource({ principal, sourceId });'],
    ['a call of the source decision', 'await policy.decideSource?.({ principal, sourceId });'],
    ['a method read by its name', "policy['authorizeSource'](asked);"],
    ['a method taken off the policy', 'const { decideSource } = policy;'],
    ['a method handed on', 'const ask = policy.authorizeSource;'],
  ])('reports %s in product code, naming the file and the line', (_name, text) => {
    expect(reported(`${API}/graph/a.ts`, `\n${text}`)).toMatchObject([{ rule: 'policy-source', file: `${API}/graph/a.ts`, line: 2 }]);
    expect(reported('ee/ask/src/a.ts', text)).toHaveLength(1);
  });

  it('lets the resolver ask, and tests and their support', () => {
    const text = 'await policy.decideSource(asked);';
    expect(reported(`${API}/identity/source-decision.ts`, text)).toEqual([]);
    expect(reported(`${API}/gate/a.test.ts`, text)).toEqual([]);
    expect(reported(`${API}/testing/a.ts`, text)).toEqual([]);
  });

  it('does not report a policy that implements the methods', () => {
    expect(reported(`${API}/seams/a.ts`, 'export const policy = { authorizeSource: () => Promise.resolve({ allowed: true }) };')).toEqual([]);
    expect(reported('ee/policy/src/a.ts', 'async function decideSource(asked) { return decide(asked); }\nreturn { decideSource, async authorizeSource(asked) { return decideSource(asked); } };')).toEqual([]);
  });
});

describe('the repository', () => {
  it('asks the policy about a source in the resolver alone', () => {
    const files = loadTree(repoRoot, { include: POLICY_SOURCE_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    expect(formatViolations(checkPolicySource(files))).toBe('');
  });
});
