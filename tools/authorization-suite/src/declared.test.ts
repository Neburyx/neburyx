import { describe, expect, it } from 'vitest';
import { declaresCase } from './declared.ts';

const file = (body: string) => `import { beforeEach, describe, expect, it, test } from 'vitest';\nimport { ROWS } from './rows.js';\n${body}`;
const inSuite = (body: string) => file(`describe('a viewer', () => {\n${body}\n});`);

const PLAIN = `
beforeEach(() => {});
const PLANS = [['a path'], ['a search']] as const;
const MORE = [...PLANS, ['a count']] as const;
const TYPED: readonly (readonly [string, number])[] = [['a capture', 1]];
const note = TYPED.length + PLANS.find(([name]) => name === 'a path').length;
describe('a person with no grant', () => {
  it('is answered as not there', () => {});
  test('is told no more', async () => {});
  it.each(MORE)('refuses %s', (_name) => {});
  it.each(TYPED)('refuses %s, however it asks', () => {});
  it.each(['a pack', 'a file'] as const)('refuses the reading of %s', () => {});
  it.each([['a view', 'json']])('refuses %s as %s', () => {});
  it.each([{ kind: 'a table', as: 'csv' }])('refuses $kind written as $as', () => {});
  describe('who asks again', () => {
    it('is told nothing', () => {});
  });
});
describe.each([['the right is withdrawn'], ['the version moves']] as const)('%s', () => {
  it.each(['a lookup'])('refuses %s', () => {});
});
`;

describe('whether a file declares a test', () => {
  it.each([
    ['a plain test', 'a person with no grant', 'is answered as not there', undefined],
    ['a test by its other name', 'a person with no grant', 'is told no more', undefined],
    ['a row of a constant table', 'a person with no grant', 'refuses a search', 'refuses %s'],
    ['a row of a table a table spreads', 'a person with no grant', 'refuses a path', 'refuses %s'],
    ['a row beside a spread', 'a person with no grant', 'refuses a count', 'refuses %s'],
    ['a row of a table typed readonly that is also read elsewhere', 'a person with no grant', 'refuses a capture, however it asks', 'refuses %s, however it asks'],
    ['a row written in place', 'a person with no grant', 'refuses the reading of a file', 'refuses the reading of %s'],
    ['a row that fills two columns', 'a person with no grant', 'refuses a view as json', 'refuses %s as %s'],
    ['a row that fills its keys', 'a person with no grant', 'refuses a table written as csv', 'refuses $kind written as $as'],
    ['a test of a suite inside a suite', 'a person with no grant > who asks again', 'is told nothing', undefined],
    ['a test of a row of a suite', 'the version moves', 'refuses a lookup', 'refuses %s'],
  ])('finds %s', (_name, suite, title, written) => {
    expect(declaresCase(file(PLAIN), suite, title, written)).toBe(true);
  });

  it.each([
    ['another suite', 'a person with no grant', 'is told nothing', undefined],
    ['a row the table does not hold', 'a person with no grant', 'refuses a pack', 'refuses %s'],
    ['another title written for the row', 'a person with no grant', 'refuses a pack', 'refuses the reading of %ss'],
    ['columns in another order', 'a person with no grant', 'refuses json as a view', 'refuses %s as %s'],
  ])('finds no test under %s', (_name, suite, title, written) => {
    expect(declaresCase(file(PLAIN), suite, title, written)).toBe(false);
  });

  const may = "it('may look', () => {});";
  it.each([
    ['it is skipped', "it.skip('may look', () => {});"],
    ['it runs only if something holds', "it.runIf(false)('may look', () => {});"],
    ['it is left to write', "it.todo('may look');"],
    ['it is expected to fail', "it.fails('may look', () => {});"],
    ['it has no body', "it('may look');"],
    ['it has options', "it('may look', { skip: true }, () => {});"],
    ['it has options by name', "it('may look', options, () => {});"],
    ['its body is named elsewhere', "it('may look', body);"],
    ['it stands under a condition', `if (enabled) { ${may} }`],
    ['it follows an and', "enabled && it('may look', () => {});"],
    ['it stands in a loop', `for (const each of MORE) ${may}`],
    ['it stands in a function', `const later = () => { ${may} };`],
    ['it follows a return', `if (!enabled) return;\n${may}`],
    ['it skips itself', "it('may look', ({ skip }) => { skip(); });"],
    ['a hook skips it', `beforeEach((context) => { context.skip(); });\n${may}`],
    ['it takes the test context', "it('may look', (context) => aside(context));"],
    ['a before hook takes the test context', `beforeEach((context) => aside(context));\n${may}`],
    ['a before hook is named elsewhere', `beforeEach(aside);\n${may}`],
    ['a hook goes around each test', `aroundEach(async (run) => run());\n${may}`],
    ['its title is not written in place', 'it(TITLE, () => {});'],
  ])('finds no test where %s', (_name, body) => {
    expect(declaresCase(inSuite(body), 'a viewer', 'may look')).toBe(false);
  });

  it.each([
    ['its options skip it', file(`describe('a viewer', { skip: true }, () => { ${may} });`)],
    ['it is skipped', file(`describe.skip('a viewer', () => { ${may} });`)],
    ['it runs only if something holds', file(`describe.skipIf(true)('a viewer', () => { ${may} });`)],
    ['`it` is not that of Vitest', `import { describe } from 'vitest';\nconst it = () => {};\ndescribe('a viewer', () => { ${may} });`],
    ['`describe` comes from elsewhere', `import { it } from 'vitest';\nimport { describe } from './suites.js';\ndescribe('a viewer', () => { ${may} });`],
    ['a runner is passed on', inSuite(`const run = it.skip;\nvoid [it];\n${may}`)],
    ['another test is the only one run', inSuite(`${may}\nit.only('may not', () => {});`)],
  ])('finds no test in a suite where %s', (_name, source) => {
    expect(declaresCase(source, 'a viewer', 'may look')).toBe(false);
  });

  it.each([
    ['cut', "const TABLE = ['vault', 'hangar'] as const;", 'TABLE.slice(1)'],
    ['filtered', "const TABLE = ['vault', 'hangar'] as const;", 'TABLE.filter(Boolean)'],
    ['made by a mapping', "const TABLE = ['vault'] as const;", "TABLE.map(() => 'hangar')"],
    ['made from an object', "const WRITTEN = { vault: 'body' } as const;", 'Object.keys(WRITTEN)'],
    ['made by a function', "const made = () => ['vault'];", 'made()'],
    ['taken by index', "const TABLE = ['vault'] as const;", '[TABLE[0]]'],
    ['imported', '', 'ROWS'],
    ['imported and spread', '', '[...ROWS]'],
    ['one that may be changed', "const TABLE = ['vault'];\nTABLE.shift();", 'TABLE'],
    ['not a constant', "let TABLE = ['vault'] as const;\nTABLE = [] as const;", 'TABLE'],
    ['one of two of that name', "const TABLE = ['vault'] as const;\nfunction other(TABLE: string[]) { return TABLE; }", 'TABLE'],
    ['one that spreads what is not read', "const TABLE = [...ROWS] as const;", 'TABLE'],
  ])('reads no row of a table that is %s', (_name, before, table) => {
    expect(declaresCase(file(`${before}\nit.each(${table})('%s', () => {});`), '', 'vault', '%s')).toBe(false);
  });

  it.each([
    ['is in another column than the one the title takes', "['a renamed page', 'vault']", '%s'],
    ['is a property the title does not take', "{ label: 'hangar', was: 'vault' }", '$label'],
    ['may be overwritten by a spread', "{ label: 'vault', ...more }", '$label'],
    ['is not written out', "[PLAN, 'vault']", '%s'],
    ['is asked for by a mark that is not read', "['vault']", '%j'],
    ['is asked for by the whole row', "['vault']", '$0'],
  ])('takes no title from a row where the label %s', (_name, row, written) => {
    expect(declaresCase(file(`it.each([${row}])('${written}', () => {});`), '', 'vault', written)).toBe(false);
  });
});
