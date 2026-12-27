import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Entries, Surroundings } from '@neburyx/test-register';
import { privateIdentifierIn } from '../../evidence-suite/src/testing/readme-table.js';
import { CLAIMS } from './claims.js';
import { CI_COMMAND, parseRegister, problems, readRegister, RUN_BY_THE_COMMAND, SUITE_COMMAND } from './register.js';
import { commandRuns, runProblems, type Jobs, type Scripts } from './runs.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const text = (file: string) => readFileSync(resolve(root, file), 'utf8');
const read = (file: string) => (existsSync(resolve(root, file)) ? text(file) : undefined);
// files of this repository, whose shape the tests below would fail on
const scriptsOf = (directory: string) => (JSON.parse(text(`${directory}/package.json`)) as { scripts: Record<string, string> }).scripts;
const workflow = parse(text('.github/workflows/ci.yml')) as { jobs: Record<string, { steps: { run?: string }[] }> };
const jobs: Jobs = Object.fromEntries(Object.entries(workflow.jobs).map(([name, job]) => [name, job.steps.flatMap((step) => step.run ?? [])]));
const scripts: Scripts = {
  root: scriptsOf('.'),
  packages: [
    { name: '@neburyx/api', directory: 'services/api', scripts: scriptsOf('services/api') },
    { name: '@neburyx/audit-suite', directory: 'tools/audit-suite', scripts: scriptsOf('tools/audit-suite') },
  ],
};
const filesUnder = (directory: string) =>
  readdirSync(resolve(root, directory), { recursive: true, encoding: 'utf8' })
    .filter((file) => !file.split('/').includes('node_modules'))
    .map((file) => `${directory}/${file}`);
const postgresTests = ['services/api/src', 'tools/audit-suite/src'].flatMap(filesUnder).filter((file) => file.endsWith('.integration.test.ts'));
const trail = postgresTests.filter((file) => RUN_BY_THE_COMMAND.some((pattern) => pattern.test(file)));

describe('the register of the audit trail', () => {
  it('holds every claim, each proved by a test the command runs', () => {
    expect(problems(readRegister(), { cases: CLAIMS, ciRuns: Object.values(jobs).flat(), read })).toEqual([]);
  });

  it('names only tests that the command runs and that one CI job runs', () => {
    const named = readRegister().proved.map((row) => row.file);
    expect(named.length).toBeGreaterThan(0);
    expect(runProblems(named, SUITE_COMMAND, jobs, scripts)).toEqual([]);
  });
});

describe('what runs the Postgres tests of the trail', () => {
  it('is the command and the audit job, for each test of the trail and no other test', () => {
    expect(trail.length).toBeGreaterThan(30);
    expect(runProblems(trail, SUITE_COMMAND, jobs, scripts)).toEqual([]);
    expect(trail.filter((file) => !(jobs['audit'] ?? []).some((run) => commandRuns(run, file, scripts)))).toEqual([]);
    const others = postgresTests.filter((file) => !trail.includes(file));
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((file) => commandRuns(SUITE_COMMAND, file, scripts) || (jobs['audit'] ?? []).some((run) => commandRuns(run, file, scripts)))).toEqual([]);
  });

  const file = 'services/api/src/audit/verify-chain.integration.test.ts';

  it('reports a test that no job runs, as when the workflow drops the script', () => {
    const without = { ...jobs, audit: (jobs['audit'] ?? []).filter((run) => run !== CI_COMMAND) };
    expect(runProblems([file], SUITE_COMMAND, without, scripts)).toEqual([`${file} is run by no CI job`]);
  });

  it('reports a test that two jobs run, as when the integration tests no longer leave it out', () => {
    const packages = scripts.packages.map((pkg) =>
      pkg.name === '@neburyx/api' ? { ...pkg, scripts: { ...pkg.scripts, 'test:integration:except-identity': 'vitest run --config vitest.integration.config.ts' } } : pkg,
    );
    expect(runProblems([file], SUITE_COMMAND, jobs, { ...scripts, packages })).toEqual([`${file} is run by more than one CI job: integration, audit`]);
  });

  it('reports a test the command does not run', () => {
    const other = 'services/api/src/db/commit-answer.integration.test.ts';
    expect(runProblems([other], SUITE_COMMAND, jobs, scripts)).toEqual([`${other} is not run by ${SUITE_COMMAND}`]);
  });
});

describe('the check of the register', () => {
  const entry = { name: 'A', file: 'services/api/src/audit/a.integration.test.ts', title: 'does the thing' };
  const sound: Entries = { proved: [entry], oncePerEpic: [], pending: [] };
  const surroundings: Surroundings = { cases: ['A'], ciRuns: [CI_COMMAND], read: () => "  it('does the thing', () => {});\n" };
  const found = (register: Entries, changed: Partial<Surroundings> = {}) => problems(register, { ...surroundings, ...changed });

  it('accepts a sound register', () => {
    expect(found(sound)).toEqual([]);
  });

  it.each<[string, Entries, Partial<Surroundings>, string]>([
    ['a test that is gone with its file', sound, { read: () => undefined }, '"A" names a file that does not exist'],
    ['a test that was renamed', sound, { read: () => "  it('does another thing', () => {});\n" }, '"A" names a test'],
    ['a skipped test', sound, { read: () => "  it.skip('does the thing', () => {});\n" }, 'does not declare'],
    ['a test in a skipped group', sound, { read: () => "describe.skip('group', () => {\n  it('does the thing', () => {});\n});\n" }, 'may not run'],
    ['a test in a group that runs on a condition', sound, { read: () => "describe.skipIf(true)('group', () => {\n  it('does the thing', () => {});\n});\n" }, 'may not run'],
    ['a file where another test is marked to run alone', sound, { read: () => "  it('does the thing', () => {});\n  it.only('other', () => {});\n" }, 'may not run'],
    ['a claim with no row', sound, { cases: ['A', 'B'] }, '"B" has no row'],
    ['a row for no claim', sound, { cases: [] }, '"A" is not a listed case'],
    ['a file the command does not run', { ...sound, proved: [{ ...entry, file: 'services/api/src/app.test.ts' }] }, {}, '"A" names a file the command does not run'],
    ['a command no CI job runs', sound, { ciRuns: ['pnpm test:integration'] }, 'no CI job'],
    ['a pending row that names nothing', { proved: [], oncePerEpic: [], pending: [{ name: 'A', missing: '' }] }, {}, '"A" is pending with nothing named'],
    ['a claim left pending with what is missing named', { proved: [], oncePerEpic: [], pending: [{ name: 'A', missing: 'a test' }] }, {}, '"A" is pending: every claim has its proof'],
  ])('reports %s', (_case, register, changed, words) => {
    expect(found(register, changed)).toEqual(expect.arrayContaining([expect.stringContaining(words)]));
  });

  it('refuses a row of the wrong width and a missing section', () => {
    expect(() => parseRegister('## Proved\n\n| a |\n|---|\n| only |\n')).toThrow('3 cells');
    expect(() => parseRegister('nothing')).toThrow('no section');
  });
});

describe('the words of the suite', () => {
  const identifiers = (files: readonly string[], contents: (file: string) => string) => files.flatMap((file) => privateIdentifierIn(contents(file)) ?? []);

  it('hold no planning number and no coverage tag, in any file', () => {
    const files = filesUnder('tools/audit-suite').filter((file) => /\.(ts|json|md)$/.test(file));
    expect(files.length).toBeGreaterThan(5);
    expect(identifiers(files, text)).toEqual([]);
  }, 30_000);

  it('are checked by something that finds one', () => {
    const planted = [['EP', '1'].join('-'), ['S', '9'].join('')];
    expect(planted.flatMap((word) => identifiers(['a.ts'], () => `// see ${word}`))).toEqual(planted);
  });
});
