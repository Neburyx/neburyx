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
`;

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
  ])('is not there when %s', (_name, suite, title, row) => {
    expect(declaresCase(source, suite, title, row)).toBe(false);
  });
});
