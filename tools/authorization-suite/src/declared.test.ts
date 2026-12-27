import { describe, expect, it } from 'vitest';
import { declaresCase } from './declared.ts';

const source = `
const PLANS = [['a path'], ['a search']];
const MORE = [...PLANS, ['a count']];
const note = 'is answered as not there';
const gone = "['an export']";
describe('a person with no grant', () => {
  it('is answered as not there', () => {});
  it.each(MORE)('refuses %s', () => {});
  describe('who asks again', () => {
    it.fails('is told nothing', () => {});
  });
});
describe.each([['a capture'], ['a pack']])('a reading of %s', () => {
  it('is refused', () => {});
});
describe('a viewer', () => {
  it('may look', () => { it; });
});
describe.skip('a suite left out', () => {
  it('is kept', () => {});
});
describe('a suite with tests left out', () => {
  it.skip('is skipped', () => {});
  it.skipIf(true)('is skipped on a condition', () => {});
  it.runIf(false).each(PLANS)('reads %s', () => {});
  it.todo('is still to write');
});
describe('a suite that decides', () => {
  if (enabled) {
    it('is kept under a condition', () => {});
    describe('under a condition', () => {
      it('is kept too', () => {});
    });
  }
  enabled && it('is kept by an and', () => {});
  enabled ? it('is kept by a choice', () => {}) : undefined;
  for (const each of MORE) it('is kept in a loop', () => {});
  const later = () => {
    it('is kept in a function nothing calls', () => {});
  };
  if (!enabled) return;
  it('is kept after a return', () => {});
});
`;

const importing = `
import { ROWS as TABLE } from './rows.js';
describe('a person with no grant', () => {
  it.each(TABLE)('refuses %s', () => {});
});
`;
const rows = (held: readonly string[]) => () => ({ path: 'rows.ts', source: `export const ROWS = [${held.map((each) => `{ hidden: '${each}' }`).join(', ')}] as const;` });

const tabled = (table: string) => `
import { ROWS } from './rows.js';
const WRITTEN = { 'POST /one': 'body', 'GET /two': 'query' } as const;
const ROUTES = Object.fromEntries(Object.entries(WRITTEN).map(([route, where]) => [route, where]));
const made = () => ['made row'];
it.each(${table})('refuses %s', () => {});
`;
const gives = (table: string, row: string) => declaresCase(tabled(table), '', 'refuses %s', row, 'case.test.ts', rows(['vault', 'hangar']));

describe('a case as a file declares it', () => {
  it.each([
    ['a test in its suite', 'a person with no grant', 'is answered as not there', undefined],
    ['a row of a table that another table holds', 'a person with no grant', 'refuses %s', "['a search']"],
    ['a test of a suite within a suite', 'a person with no grant > who asks again', 'is told nothing', undefined],
    ['a row of the table of its suite', 'a reading of %s', 'is refused', "['a pack']"],
  ])('is there for %s', (_name, suite, title, row) => {
    expect(declaresCase(source, suite, title, row)).toBe(true);
  });

  it.each([
    ['the test stands in another suite', 'a viewer', 'is answered as not there', undefined],
    ['the title only stands in a value', 'a viewer', 'is told nothing', undefined],
    ['the suite it is in is left out of its name', 'who asks again', 'is told nothing', undefined],
    ['the row is gone from the table and written elsewhere', 'a person with no grant', 'refuses %s', "['an export']"],
    ['the row is in the table of another test', 'a person with no grant', 'refuses %s', "['a pack']"],
    ['the title was made longer', 'a viewer', 'may', undefined],
    ['its suite is skipped', 'a suite left out', 'is kept', undefined],
    ['the test is skipped', 'a suite with tests left out', 'is skipped', undefined],
    ['the test is skipped on a condition', 'a suite with tests left out', 'is skipped on a condition', undefined],
    ['its table is run on a condition', 'a suite with tests left out', 'reads %s', "['a path']"],
    ['the test is still to write', 'a suite with tests left out', 'is still to write', undefined],
    ['the test stands under a condition', 'a suite that decides', 'is kept under a condition', undefined],
    ['its suite stands under a condition', 'a suite that decides > under a condition', 'is kept too', undefined],
    ['the test follows an and', 'a suite that decides', 'is kept by an and', undefined],
    ['the test is one side of a choice', 'a suite that decides', 'is kept by a choice', undefined],
    ['the test stands in a loop', 'a suite that decides', 'is kept in a loop', undefined],
    ['the test stands in a function of its own', 'a suite that decides', 'is kept in a function nothing calls', undefined],
    ['the test follows a return', 'a suite that decides', 'is kept after a return', undefined],
    ['the case of a table names no row', 'a person with no grant', 'refuses %s', undefined],
    ['the row only names the table', 'a person with no grant', 'refuses %s', 'MORE'],
  ])('is not there when %s', (_name, suite, title, row) => {
    expect(declaresCase(source, suite, title, row)).toBe(false);
  });

  it.each([
    ['ROWS', "'vault'"],
    ['[...ROWS, 1]', "'hangar'"],
    ['[ROWS[1]]', "'hangar'"],
    ['ROWS.map((each) => [each])', "'vault'"],
    ["ROWS.flatMap((each) => ['a', 'b'].map((group) => [group, each]))", "'vault'"],
    ['Object.entries(ROUTES)', "'GET /two'"],
    ['made()', "'made row'"],
  ])('finds in the table %s the row it gives', (table, row) => {
    expect(gives(table, row)).toBe(true);
  });

  it.each([
    ['ROWS.slice(1)', "'vault'"],
    ['ROWS.filter(Boolean)', "'vault'"],
    ['[ROWS[1]]', "'vault'"],
    ['ROWS.flatMap(() => [])', "'vault'"],
    ['ROWS.map(cut).slice(0, 0)', "'vault'"],
    ['cut(ROWS)', "'vault'"],
  ])('finds in the table %s no row it may not give', (table, row) => {
    expect(gives(table, row)).toBe(false);
  });

  it.each<[string, string, boolean]>([
    ["describe('a viewer', { skip: true }, () => { it('may look', () => {}) });", 'a suite its options skip', false],
    ["describe('a viewer', () => { it('may look', { skip: true }, () => {}) });", 'a test its options skip', false],
    ["describe('a viewer', () => { it('may look', { todo: true }, () => {}) });", 'a test its options leave to write', false],
    ["describe('a viewer', options, () => { it('may look', () => {}) });", 'a suite whose options are not in the text', false],
    ["const LIMIT = 9_000;\ndescribe('a viewer', { timeout: LIMIT }, () => { it('may look', () => {}, LIMIT) });", 'a suite and a test with a time limit', true],
  ])('reads the options in %#: %s', (written, _what, there) => {
    expect(declaresCase(written, 'a viewer', 'may look')).toBe(there);
  });

  it('is there for a row of an imported table, and not once the row has left it', () => {
    const declared = (held: readonly string[]) => declaresCase(importing, 'a person with no grant', 'refuses %s', "hidden: 'vault'", 'case.test.ts', rows(held));
    expect([declared(['vault', 'hangar']), declared(['hangar'])]).toEqual([true, false]);
  });
});
