import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { CACHE_SCAN_ROOTS, checkCacheRegister } from './cache-register.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const API = 'services/api/src';
const reported = (text: string, register: Readonly<Record<string, string>> = {}, path = `${API}/graph/a.ts`) => checkCacheRegister([{ path, text }], register);

describe('the register of the caches of the server', () => {
  it.each([
    ['at the top of a module', 'const held = new Map<string, number>();'],
    ['in a function that builds a part of the server', 'export function createThing() {\n  const held = new Map();\n  return held;\n}'],
    ['in a field of a class', 'class Thing { private readonly held = new WeakMap<object, number>(); }'],
    ['in a member of the object a builder returns', 'export const createThing = () => ({ held: new Set<string>() });'],
    ['in a builder of another name', 'export function buildCache() {\n  const held = new Map();\n  return held;\n}'],
    ['made with members and written to later', 'const held = new Map([["a", 1]]);\nexport const keep = (key: string) => held.set(key, 2);'],
  ])('reports a new collection %s', (_name, text) => {
    expect(reported(text)).toMatchObject([{ rule: 'cache-register', file: `${API}/graph/a.ts`, specifier: `${API}/graph/a.ts held` }]);
    expect(reported(text, { [`${API}/graph/a.ts held`]: 'a reason' })).toEqual([]);
  });

  it('does not report a collection that lives for one call, or one made with its members and only read', () => {
    expect(reported('export function sum(rows) { const seen = new Set(); return seen; }')).toEqual([]);
    expect(reported('export function createThing() { return (rows) => { const seen = new Set(); return seen; }; }')).toEqual([]);
    expect(reported("const NAMES = new Set(['a']);\nexport const known = (name: string) => NAMES.has(name);")).toEqual([]);
  });

  it('does not report tests and their support', () => {
    const text = 'const held = new Map();';
    expect(reported(text, {}, `${API}/graph/a.test.ts`)).toEqual([]);
    expect(reported(text, {}, `${API}/testing/a.ts`)).toEqual([]);
  });

  it('reports an entry that names nothing', () => {
    expect(reported('export const x = 1;', { [`${API}/graph/a.ts gone`]: 'a reason' })).toMatchObject([{ specifier: `${API}/graph/a.ts gone` }]);
  });
});

describe('the repository', () => {
  it('holds no collection that outlives a call and is not registered, and no entry for one that is gone', () => {
    const files = loadTree(repoRoot, { include: CACHE_SCAN_ROOTS });
    expect(files.length).toBeGreaterThan(100);
    expect(formatViolations(checkCacheRegister(files))).toBe('');
  });
});
