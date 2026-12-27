import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { edited } from './edit.ts';
import { sourceAliasesOf } from './aliases.ts';
import { mutants } from './mutants.ts';
import { PATHS } from './paths.ts';
import { readRegister } from './register.ts';
import { casesListed } from './reported.ts';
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

const register = readRegister();
const filled = [...register.proved, ...register.oncePerEpic];
const testOf = (path: string, file: string, title: string) => `${path}: ${file}: ${title}`;
const listed = new Map<string, readonly string[]>();
for (const row of filled) {
  const [path = '', concern = ''] = row.name.split(' · ');
  const test = testOf(path, row.file, row.title);
  listed.set(test, [...new Set([...(listed.get(test) ?? []), concern])]);
}
const concernsOf = (each: Case): readonly string[] => listed.get(testOf(each.path, each.file, each.declared ?? each.title)) ?? [];
/** A test listed under one concern proves that one; under several, only the ones its case names. */
const provedBy = (each: Case): readonly string[] => (concernsOf(each).length > 1 ? (each.concerns ?? []) : concernsOf(each));

/** The cells the register fills with a test that no mutant makes fail: nothing shows that the test would notice if the check were gone. */
function cellsWithoutMutant(of: readonly Mutant[]): string[] {
  const covered = new Set(of.flatMap((mutant) => mutant.cases.flatMap((each) => provedBy(each).map((concern) => `${each.path} · ${concern}`))));
  return [...new Set(filled.map((row) => row.name))].filter((cell) => !covered.has(cell));
}

describe('the names a run gave the tests the register proves', () => {
  const listed = casesListed();

  it('are listed for each of those tests and for no other, at least one each', () => {
    const titles = Object.entries(listed).flatMap(([file, each]) => Object.entries(each).filter(([, names]) => names.length > 0).map(([title]) => `${file}: ${title}`));
    expect(titles.sort()).toEqual([...new Set(register.proved.map((row) => `${row.file}: ${row.title}`))].sort());
  });

  it('hold the name of every case of a mutant, so that the row a case names is one that ran', () => {
    const unknown = mutants.flatMap((mutant) => mutant.cases.filter((each) => !Object.values(listed[each.file] ?? {}).flat().includes(`${each.suite} > ${each.title}`)).map((each) => `${mutant.id}: ${each.suite} > ${each.title}`));
    expect(unknown).toEqual([]);
  });
});

describe('a case of a test the register lists under several concerns', () => {
  const cases = mutants.flatMap((mutant) => mutant.cases.map((each) => ({ id: mutant.id, each })));

  it('says which of them the mutant proves, and names no other', () => {
    const silent = cases.filter(({ each }) => concernsOf(each).length > 1 && (each.concerns ?? []).length === 0);
    const astray = cases.filter(({ each }) => each.concerns !== undefined && (concernsOf(each).length < 2 || each.concerns.some((concern) => !concernsOf(each).includes(concern))));
    expect([...silent, ...astray].map(({ id, each }) => `${id}: ${each.title}`)).toEqual([]);
  });

  it('gives no credit to the other concern when the only mutant of that one is taken away', () => {
    const [shared] = cases.filter(({ each }) => concernsOf(each).length > 1);
    if (shared === undefined) throw new Error('no case of a test listed under several concerns');
    const [kept = '', other = ''] = concernsOf(shared.each);
    const only: Mutant = { id: 'only', edits: [], cases: [{ ...shared.each, concerns: [kept] }] };
    expect(cellsWithoutMutant([only])).not.toContain(`${shared.each.path} · ${kept}`);
    expect(cellsWithoutMutant([only])).toContain(`${shared.each.path} · ${other}`);
  });
});

describe('a cell the register fills', () => {
  it('has a mutant that makes a named test of it fail', () => {
    expect(cellsWithoutMutant(mutants)).toEqual([]);
  });

  it('is named when its mutant is taken away', () => {
    expect(cellsWithoutMutant(mutants.filter((mutant) => mutant.id !== 'derived-rules-may-end-at-a-hidden-type'))).toEqual(['search · derived links', 'listings · derived links']);
  });
});

/** A message cut off before anything the assertion found: every assertion of its shape gives it. */
const SHAPE_ONLY = /^(expected [\[{'", ]*\w*[, ]*|to [a-z ]+)$/;

describe('the failure a case records', () => {
  it('names the assertion or holds what it found, not only its shape', () => {
    expect(['expected { text', 'expected [ { packId', 'expected [ 304, ', 'to have a length of'].filter((each) => !SHAPE_ONLY.test(each))).toEqual([]);
    expect(mutants.flatMap((mutant) => mutant.cases.filter((each) => SHAPE_ONLY.test(each.failure)).map((each) => `${mutant.id}: ${each.failure}`))).toEqual([]);
  });
});

describe('a path that is proved by the sweep of every route', () => {
  const swept = mutants.flatMap((mutant) => mutant.cases.filter((each) => each.file === 'services/api/src/identity/refusal-sweep.test.ts'));

  it('records one of its own routes as let through, so that another route cannot stand for it', () => {
    expect(swept.length).toBeGreaterThan(0);
    expect(swept.filter((each) => !PATHS[each.path]?.some((route) => each.failure.startsWith(`[${route} answered `)))).toEqual([]);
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
