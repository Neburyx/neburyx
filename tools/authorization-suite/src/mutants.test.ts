import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { edited } from './edit.ts';
import { sourceAliasesOf } from './aliases.ts';
import { mutants } from './mutants.ts';
import { readRegister } from './register.ts';
import { problemsOf, select } from './runner.ts';
import type { Case, Edit, Mutant } from './types.ts';

// What keeps the list of mutants true without a run of it, and without a build: a change of the product that moves a check or renames its test is named here.

const repository = fileURLToPath(new URL('../../../', import.meta.url));

describe('the mutants of the product', () => {
  it.each(mutants.map((mutant) => [mutant.id, mutant] as const))('%s still matches its source and names tests that are there', (_id, mutant) => {
    expect(problemsOf(mutant, repository)).toEqual([]);
  });

  it('have ids of their own', () => {
    expect(select(mutants, [])).toHaveLength(mutants.length);
  });

  const [first] = mutants as readonly [Mutant];
  const [edit] = first.edits as readonly [Edit];
  const [named] = first.cases as readonly [Case];
  it.each([
    ['text that is not in the file', { ...first, edits: [{ ...edit, find: 'no such text' }] }, /0 times/],
    ['a change that no longer parses', { ...first, edits: [{ ...edit, replace: 'return (' }] }, /no longer parses/],
    ['a test file that is gone', { ...first, cases: [{ ...named, file: 'services/api/src/gone.test.ts' }] }, /is not there/],
    ['a case that is gone', { ...first, cases: [{ ...named, title: 'a title no test has' }] }, /has no case/],
    ['a failure that says too little', { ...first, cases: [{ ...named, failure: 'AssertionError: no' }] }, /says too little/],
  ] as const)('reports %s', (_name, mutant, said) => {
    expect(problemsOf(mutant, repository).join('\n')).toMatch(said);
  });
});

/** The cells the register fills with a test that no mutant makes fail: nothing shows that the test would notice if the check were gone. */
function cellsWithoutMutant(of: readonly Mutant[]): string[] {
  const held = new Set(of.flatMap((mutant) => mutant.cases.map((each) => `${each.path}: ${each.file}: ${each.declared ?? each.title}`)));
  const register = readRegister();
  const filled = [...register.proved, ...register.oncePerEpic];
  const covered = new Set(filled.filter((row) => held.has(`${row.name.split(' · ')[0] ?? ''}: ${row.file}: ${row.title}`)).map((row) => row.name));
  return [...new Set(filled.map((row) => row.name))].filter((cell) => !covered.has(cell));
}

describe('a cell the register fills', () => {
  it('has a mutant that makes a named test of it fail', () => {
    expect(cellsWithoutMutant(mutants)).toEqual([]);
  });

  it('is named when its mutant is taken away', () => {
    expect(cellsWithoutMutant(mutants.filter((mutant) => mutant.id !== 'derived-rules-may-end-at-a-hidden-type'))).toEqual(['search · derived links', 'listings · derived links']);
  });
});

describe('the text of a mutated file', () => {
  it.each([
    ['is not there', 'z', /0 times/],
    ['is there twice', 'a', /2 times/],
    ['is empty', '', /empty string/],
  ])('refuses an edit whose text %s', (_name, find, said) => {
    expect(() => edited('a b a', [{ file: 'f', find, replace: 'c' }], 'm')).toThrow(said);
  });

  const change = (find: string, replace: string) => ({ file: 'f', find, replace });

  it('looks for every text in the file as it is, not in what another edit puts there', () => {
    expect(() => edited('a', [change('a', 'b c'), change('c', 'd')], 'm')).toThrow(/0 times/);
    expect(edited('one two three', [change('one', 'three'), change('three', 'one')], 'm')).toBe('three two one');
  });

  it('refuses two edits that change the same text', () => {
    expect(() => edited('abc', [change('ab', 'x'), change('bc', 'y')], 'm')).toThrow(/same text/);
  });

  it('refuses a replacement that changes nothing', () => {
    expect(() => edited('a b', [{ file: 'f', find: 'b', replace: 'b' }], 'm')).toThrow(/replaces/);
  });
});

describe('the packages a run loads from their source', () => {
  it('are every workspace package that is loaded as built output, with each of its entry points', () => {
    const names = sourceAliasesOf(repository).map((alias) => alias.find.source.replace(/[\^$\\]/g, ''));
    expect(names).toEqual(expect.arrayContaining(['@neburyx/ee-policy', '@neburyx/ee-ask', '@neburyx/ee-evidence', '@neburyx/ee-evidence/testing', '@neburyx/ee-auth', '@neburyx/ee-ai-runtime', '@neburyx/ee-assistant-agent', '@neburyx/contracts']));
  });
});
