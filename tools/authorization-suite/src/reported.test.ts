import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { casesRun, reportedIn, unlike, unproved, type Reported } from './reported.ts';
import { CONFIG } from './runner.ts';
import { createFixture, TEST_FILE } from './testing/fixture.ts';

const file = 'services/api/src/guard.test.ts';
const other = 'services/api/src/other.test.ts';
const ran = (tests: Reported['tests'], of = file): Reported[] => [{ file: of, tests }];
const passed = (title: string, ...ancestorTitles: string[]) => ({ ancestorTitles, title, status: 'passed' });
const left = (title: string, status: string) => ({ ancestorTitles: [], title, status });
const named = { file, title: 'is answered as not there' };

describe('what a run shows of the named tests', () => {
  it('has nothing to say of a named test that passed, each row of a table among them', () => {
    const rows = [named, { file, title: 'refuses %s with %j, and reads nothing' }, { file, title: 'is refused once masking begins: $name' }];
    const tests = [passed('is answered as not there'), passed('refuses a path with {"hops":1}, and reads nothing'), passed('refuses a search with [], and reads nothing'), passed('is refused once masking begins: an export of a view')];
    expect(unproved([file], rows, ran(tests))).toEqual([]);
  });

  it.each([
    ['the title was made longer', ran([passed('is answered as not there, once')]), [`${file} ran no test called "is answered as not there"`]],
    ['the test skips itself as it runs', ran([left(named.title, 'skipped'), passed('another')]), [`${file}: "${named.title}" did not pass, it is skipped`]],
    ['the test failed', ran([left(named.title, 'failed'), passed('another')]), [`${file}: "${named.title}" did not pass, it is failed`]],
    ['its file was not run, beside one that passed', ran([passed(named.title)], other), [`${file} ran no test that passed`, `${file} ran no test called "${named.title}"`]],
  ])('says so when %s', (_name, reports, said) => {
    expect(unproved([file], [named], reports)).toEqual(said);
  });

  it('says so of one row of a table that did not pass', () => {
    const tests = [passed('refuses a path, and reads nothing'), left('refuses a search, and reads nothing', 'skipped')];
    expect(unproved([file], [{ file, title: 'refuses %s, and reads nothing' }], ran(tests))).toEqual([`${file}: "refuses a search, and reads nothing" did not pass, it is skipped`]);
  });

  it('reads from the report of a real run that a test set aside as it runs did not pass', () => {
    const fixture = createFixture();
    try {
      const cwd = join(fixture.repository, 'services/api');
      const report = join(fixture.repository, 'report.json');
      spawnSync(join(cwd, 'node_modules/.bin/vitest'), ['run', '--config', CONFIG, '--root', '.', 'src/guard.test.ts', '--reporter=json', `--outputFile=${report}`], { cwd, env: { ...process.env, NBX_MUTATION_REPOSITORY: fixture.repository } });
      const rows = ['is answered as not there', 'is set aside as it runs'].map((title) => ({ file: TEST_FILE, title }));
      expect(unproved([TEST_FILE], rows, reportedIn(report, fixture.repository))).toEqual([`${TEST_FILE}: "is set aside as it runs" did not pass, it is skipped`]);
    } finally {
      fixture.remove();
    }
  });
});

describe('the names a run gave each registered title', () => {
  const rows = [{ file, title: 'refuses %s as changed' }];
  const full = [passed('refuses an export as changed', 'a change of role'), passed('refuses an export as changed', 'a change of view'), passed('refuses a path as changed', 'a change of view')];
  const listed = casesRun(rows, ran(full));
  const gone = (name: string) => `${file}: "refuses %s as changed" no longer runs "${name}"`;

  it('has nothing to say of a run like the list', () => {
    expect(unlike(listed, casesRun(rows, ran(full)))).toEqual([]);
    expect(listed[file]?.['refuses %s as changed']).toEqual(['a change of role > refuses an export as changed', 'a change of view > refuses a path as changed', 'a change of view > refuses an export as changed']);
  });

  it.each([
    ['a suite is gone beside one with a test of the same title', full.slice(1), [gone('a change of role > refuses an export as changed')]],
    ['a row of a table is gone while its other rows pass', full.slice(0, 2), [gone('a change of view > refuses a path as changed')]],
    ['a row is skipped', [...full.slice(0, 2), { ancestorTitles: ['a change of view'], title: 'refuses a path as changed', status: 'skipped' }], [gone('a change of view > refuses a path as changed')]],
    ['one of two tests of one full name is gone', full, [gone('a change of view > refuses a path as changed')], [...full, ...full.slice(2)]],
    ['a row is new', [...full, passed('refuses a search as changed', 'a change of view')], [`${file}: "refuses %s as changed" runs "a change of view > refuses a search as changed", which the list of cases does not hold`]],
  ] as const)('says so when %s', (_name, tests, said, before?: Reported['tests']) => {
    expect(unlike(before === undefined ? listed : casesRun(rows, ran(before)), casesRun(rows, ran(tests)))).toEqual(said);
  });
});
