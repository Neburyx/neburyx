import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reportedIn, unproved, type Reported } from './reported.ts';
import { CONFIG } from './runner.ts';
import { createFixture, TEST_FILE } from './testing/fixture.ts';

const file = 'services/api/src/guard.test.ts';
const other = 'services/api/src/other.test.ts';
const ran = (tests: Reported['tests'], of = file): Reported[] => [{ file: of, tests }];
const passed = (title: string) => ({ title, status: 'passed' });
const named = { file, title: 'is answered as not there' };

describe('what a run shows of the named tests', () => {
  it('has nothing to say of a named test that passed, each row of a table among them', () => {
    const rows = [named, { file, title: 'refuses %s with %j, and reads nothing' }, { file, title: 'is refused once masking begins: $name' }];
    const tests = [passed('is answered as not there'), passed('refuses a path with {"hops":1}, and reads nothing'), passed('refuses a search with [], and reads nothing'), passed('is refused once masking begins: an export of a view')];
    expect(unproved([file], rows, ran(tests))).toEqual([]);
  });

  it.each([
    ['the title was made longer', ran([passed('is answered as not there, once')]), [`${file} ran no test called "is answered as not there"`]],
    ['the test skips itself as it runs', ran([{ title: named.title, status: 'skipped' }, passed('another')]), [`${file}: "${named.title}" did not pass, it is skipped`]],
    ['the test failed', ran([{ title: named.title, status: 'failed' }, passed('another')]), [`${file}: "${named.title}" did not pass, it is failed`]],
    ['its file was not run, beside one that passed', ran([passed(named.title)], other), [`${file} ran no test that passed`, `${file} ran no test called "${named.title}"`]],
  ])('says so when %s', (_name, reports, said) => {
    expect(unproved([file], [named], reports)).toEqual(said);
  });

  it('says so of one row of a table that did not pass', () => {
    const tests = [passed('refuses a path, and reads nothing'), { title: 'refuses a search, and reads nothing', status: 'skipped' }];
    expect(unproved([file], [{ file, title: 'refuses %s, and reads nothing' }], ran(tests))).toEqual([`${file}: "refuses a search, and reads nothing" did not pass, it is skipped`]);
  });

  it('reads from the report of a real run that a test which skips itself did not pass', () => {
    const fixture = createFixture();
    try {
      const cwd = join(fixture.repository, 'services/api');
      const report = join(fixture.repository, 'report.json');
      spawnSync(join(cwd, 'node_modules/.bin/vitest'), ['run', '--config', CONFIG, '--root', '.', 'src/guard.test.ts', '--reporter=json', `--outputFile=${report}`], { cwd, env: { ...process.env, NBX_MUTATION_REPOSITORY: fixture.repository } });
      const rows = ['is answered as not there', 'skips itself as it runs'].map((title) => ({ file: TEST_FILE, title }));
      expect(unproved([TEST_FILE], rows, reportedIn(report, fixture.repository))).toEqual([`${TEST_FILE}: "skips itself as it runs" did not pass, it is skipped`]);
    } finally {
      fixture.remove();
    }
  });
});
