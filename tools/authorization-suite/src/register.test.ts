import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { privateIdentifierIn } from '../../evidence-suite/src/testing/readme-table.js';
import { STORED_RESULTS_REGISTER } from '../../workspace-checks/src/architecture/stored-results-register.js';
import { ciRunsOf, invocationsOf, jobsOfWorkflow, jobsRunning, MUTATION_JOB, scriptsOf, type ConfigOf, type Invocation, type Scripts } from './ci-runs.ts';
import { mutants } from './mutants.ts';
import { CELLS, cellOf, CONCERNS, PATHS, ROUTE_LIST_TEST } from './paths.ts';
import { parseRegister, problems, readConsoleChecks, readRegister, uncoveredResults, type Register, type Surroundings } from './register.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const text = (file: string) => readFileSync(join(root, file), 'utf8');
const read = (file: string) => (existsSync(join(root, file)) ? text(file) : undefined);

let invocations: readonly Invocation[] = [];
let configOf: ConfigOf = () => undefined;
beforeAll(async () => {
  ({ invocations, configOf } = await ciRunsOf(root));
}, 60_000);

const jobsOf = (file: string) => jobsRunning(file, invocations, configOf);
const register = readRegister();

describe('the register of the authorization promises', () => {
  it('has each cell of each read path, and names only tests that one CI job runs', () => {
    expect(problems(register, { read, jobsOf })).toEqual([]);
    expect(register.proved.length).toBeGreaterThan(10);
  });

  it('has the test behind the list of routes run by one CI job', () => {
    expect(jobsOf(ROUTE_LIST_TEST)).toEqual(['unit']);
  });

  it('has the command of the once-per-epic cases name test files that are there, each file of a recorded run among them', () => {
    const { scripts } = JSON.parse(text('package.json')) as { readonly scripts: Readonly<Record<string, string>> };
    const command = scripts['test:authorization:neo4j'] ?? '';
    const named = [...command.matchAll(/src\/\S+\.neo4j\.test\.ts/g)].map(([file]) => `services/api/${file}`);
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((file) => read(file) === undefined)).toEqual([]);
    expect(register.oncePerEpic.map((row) => row.file).filter((file) => !named.includes(file))).toEqual([]);
  });

  it('has a cell for both tests of every result kept of a source', () => {
    expect(Object.keys(STORED_RESULTS_REGISTER.stores).length).toBeGreaterThan(10);
    expect(uncoveredResults(STORED_RESULTS_REGISTER.stores, register)).toEqual([]);
  });

  it('names a result kept anew until a cell holds its two tests', () => {
    const [access, restrictedTypes] = [{ file: 'a.test.ts', title: 'refuses once the grant is gone' }, { file: 'a.test.ts', title: 'refuses once a type is hidden' }];
    const stores = { widgets: { access, restrictedTypes } };
    const rows = (concern: string) => ({ ...register, proved: [{ name: cellOf('exports', 'source grant'), ...access }, { name: cellOf('exports', concern), ...restrictedTypes }] });
    expect(uncoveredResults(stores, { ...register, proved: [] })).toEqual(['widgets: no cell names "refuses once the grant is gone"', 'widgets: no hidden-types cell names "refuses once a type is hidden"']);
    expect(uncoveredResults(stores, rows('counts'))).toEqual(['widgets: no hidden-types cell names "refuses once a type is hidden"']);
    expect(uncoveredResults(stores, rows('hidden types'))).toEqual([]);
  });

  it('leaves no concern of search pending', () => {
    const open = [...register.pending, ...register.oncePerEpic].filter((entry) => entry.name.startsWith('search ·'));
    expect(open).toEqual([]);
    const settled = [...register.proved, ...register.notApplicable].map((entry) => entry.name);
    expect(CONCERNS.filter((concern) => !settled.includes(cellOf('search', concern)))).toEqual([]);
  });

  it('names, on its read path, every case a mutant must make fail', () => {
    const rows = register.proved.map((row) => `${row.name.split(' · ')[0] ?? ''}: ${row.file}: ${row.title}`);
    rows.push(...readConsoleChecks().map((row) => `console: ${row.file}: ${row.title}`));
    const cases = mutants.flatMap((mutant) => mutant.cases.map((each) => `${each.path}: ${each.file}: ${each.declared ?? each.title}`));
    expect(cases.length).toBeGreaterThan(1);
    expect(cases.filter((each) => !rows.includes(each))).toEqual([]);
    expect(mutants.flatMap((mutant) => mutant.cases).filter((each) => each.path !== 'console' && PATHS[each.path] === undefined)).toEqual([]);
  });
});

describe('the check of the register', () => {
  const file = 'services/api/src/search/a.test.ts';
  const whole: Register = {
    proved: [{ name: CELLS[0] ?? '', file, title: 'does the thing' }],
    oncePerEpic: [],
    pending: CELLS.slice(2).map((name) => ({ name, missing: 'a test' })),
    notApplicable: [{ name: CELLS[1] ?? '', why: 'no such thing' }],
  };
  const surroundings: Surroundings = { read: () => "  it('does the thing', () => {});\n", jobsOf: () => ['unit'] };
  const found = (changed: Partial<Register>, around: Partial<Surroundings> = {}) => problems({ ...whole, ...changed }, { ...surroundings, ...around });
  const proved = whole.proved;

  it('accepts a sound register', () => {
    expect(found({})).toEqual([]);
  });

  it('finds a title whose apostrophe is escaped in the file', () => {
    const title = 'reads another person\'s run';
    expect(found({ proved: [{ name: CELLS[0] ?? '', file, title }] }, { read: () => "  it('reads another person\\'s run', () => {});\n" })).toEqual([]);
  });

  it.each<[string, Partial<Register>, Partial<Surroundings>, string]>([
    ['a cell left out', { pending: whole.pending.slice(1) }, {}, `"${CELLS[2] ?? ''}" has no row`],
    ['a row for no cell', { pending: [...whole.pending, { name: 'search · taste', missing: 'x' }] }, {}, '"search · taste" is not a listed case'],
    ['a once-per-epic row with no recorded run', { oncePerEpic: [{ name: CELLS[0] ?? '', file, title: 'does the thing', run: '' }] }, {}, 'has no recorded run'],
    ['a test that is gone with its file', {}, { read: () => undefined }, 'names a file that does not exist'],
    ['a test that was renamed', {}, { read: () => "  it('does another thing', () => {});\n" }, 'does not declare'],
    ['a skipped test', {}, { read: () => "  it.skip('does the thing', () => {});\n" }, 'does not declare'],
    ['a test in a skipped group', {}, { read: () => "describe.skip('group', () => {\n  it('does the thing', () => {});\n});\n" }, 'may not run'],
    ['a file no CI job runs', {}, { jobsOf: () => [] }, `${file} is run by no CI job`],
    ['a file two jobs run', {}, { jobsOf: () => ['unit', 'identity'] }, `${file} is run by more than one CI job: unit, identity`],
    ['a pending row that names nothing', { pending: whole.pending.map((row) => ({ ...row, missing: '' })) }, {}, 'is pending with nothing named'],
    ['a reason that is missing', { notApplicable: [{ name: CELLS[1] ?? '', why: '' }] }, {}, 'is not applicable with no reason'],
    ['a cell excused and proved', { notApplicable: [...whole.notApplicable, { name: proved[0]?.name ?? '', why: 'no' }] }, {}, 'is not applicable and also has a row'],
  ])('reports %s', (_case, changed, around, words) => {
    expect(found(changed, around)).toEqual(expect.arrayContaining([expect.stringContaining(words)]));
  });

  it('refuses a row of the wrong width and a missing section', () => {
    expect(() => parseRegister('## Proved\n\n| a |\n|---|\n| only |\n')).toThrow('4 cells');
    expect(() => parseRegister('nothing')).toThrow('no section');
  });
});

describe('the command that runs the named tests', () => {
  const RUNS_PROOFS = 'pnpm --fail-if-no-match --filter "@neburyx/api..." --filter "@neburyx/authorization-suite..." build && pnpm --fail-if-no-match --filter @neburyx/authorization-suite test && pnpm --fail-if-no-match --filter @neburyx/authorization-suite proofs';
  const suite = scriptsOf(root).packages.find((pkg) => pkg.name === '@neburyx/authorization-suite')?.scripts ?? {};
  const runsBoth = (command: string, scripts: Readonly<Record<string, string>>) => command === RUNS_PROOFS && scripts['test'] === 'vitest run --passWithNoTests' && scripts['proofs'] === 'node src/proofs.ts';

  it('runs the checks of this package and then every named test, and nothing narrows either', () => {
    expect(runsBoth(scriptsOf(root).root['test:authorization'] ?? '', suite)).toBe(true);
  });

  it.each([
    ['the root leaves before the checks', `exit 0 && ${RUNS_PROOFS}`, suite],
    ['a failure is ignored', `${RUNS_PROOFS} || true`, suite],
    ['the checks name one file', RUNS_PROOFS, { ...suite, test: 'vitest run src/edit.test.ts' }],
    ['the named tests are not run', RUNS_PROOFS, { ...suite, proofs: 'echo proved' }],
  ])('would tell when %s', (_name, command, scripts) => {
    expect(runsBoth(command, scripts)).toBe(false);
  });
});

describe('which CI job runs a file', () => {
  const unit = 'services/api/src/search/search-pii.test.ts';
  const postgres = 'services/api/src/identity/grant-parity.integration.test.ts';
  const scripts = scriptsOf(root);
  const jobs = jobsOfWorkflow(text('.github/workflows/ci.yml'));
  const changedApi = (changed: Record<string, string>): Scripts => ({ ...scripts, packages: scripts.packages.map((pkg) => (pkg.name === '@neburyx/api' ? { ...pkg, scripts: { ...pkg.scripts, ...changed } } : pkg)) });

  it('is read from the workflow and the scripts, a matrix and a script of the root included', () => {
    expect(jobsOf(unit)).toEqual(['unit']);
    expect(jobsOf(postgres)).toEqual(['identity']);
    expect(jobsOf('services/api/src/audit/verify-chain.integration.test.ts')).toEqual(['audit']);
    expect(jobsOf('ee/auth/src/index.ts')).toEqual([]);
    expect(jobsOf('services/api/src/search/search-demo.neo4j.test.ts')).toEqual([]);
  });

  it('reports the second job when the integration tests no longer leave a test out', () => {
    const without = invocationsOf(jobs, changedApi({ 'test:integration:except-identity': 'vitest run --config vitest.integration.config.ts' }));
    expect(jobsRunning(postgres, without, configOf)).toEqual(['integration', 'identity']);
  });

  it('counts no job and no step that may be left out or whose failure is let pass', () => {
    const workflow = (job: string, step: string) => `jobs:\n  only:${job}\n    steps:\n      - run: pnpm test:unit:api${step}\n`;
    const running = (job: string, step: string) => jobsRunning(unit, invocationsOf(jobsOfWorkflow(workflow(job, step)), scripts), configOf);
    expect(running('', '')).toEqual(['only']);
    expect(running('\n    if: github.event_name == \'pull_request\'', '')).toEqual([]);
    expect(running('', '\n        if: false')).toEqual([]);
    expect(running('', '\n        continue-on-error: true')).toEqual([]);
  });

  it('runs only the named files where the command names them after a script', () => {
    const file = 'services/api/src/compose/demo.compose.test.ts';
    const running = (command: string) => jobsRunning(file, invocationsOf({ only: [command] }, scripts), configOf);
    expect(running('pnpm test:compose')).toEqual(['only']);
    expect(running('pnpm test:compose src/compose/demo.compose.test.ts')).toEqual(['only']);
    expect(running('pnpm test:compose src/compose/operations.compose.test.ts')).toEqual([]);
    expect(running('pnpm --filter @neburyx/api test src/graph/')).toEqual([]);
    expect(jobsOf(file)).toEqual(['compose']);
  });

  it.each([
    'pnpm test:unit:api -t nothing',
    'pnpm --filter @neburyx/api test --shard=1/3',
    'pnpm --silent --filter @neburyx/api test',
    'pnpm --filter "@neburyx/api^..." test',
    'pnpm test:unit:api || true',
    'pnpm test:unit:api; true',
    'exit 0 && pnpm test:unit:api',
    'exit 0\npnpm test:unit:api',
    'if [ -n "$CI" ]\nthen\npnpm test:unit:api\nfi',
    'false && pnpm test:unit:api',
    'false && pnpm test:unit:api\npnpm build',
    'node --version # && pnpm test:unit:api',
    'node -e "process.exit(1)" && pnpm test:unit:api\nnode --version',
    'echo "&& pnpm test:unit:api"',
    'pnpm test:unit:api & pnpm build',
    'pnpm test:unit:api # && pnpm build',
  ])('refuses to guess what %s runs', (command) => {
    expect(() => invocationsOf({ only: [command] }, scripts)).toThrow('cannot tell which files this runs');
  });

  it.each(['exit 0 && vitest run', 'echo vitest run', 'exit 0\nvitest run', 'true && vitest run', 'vitest run & exit 0', 'node skip.mjs vitest run', 'X=$(exit) vitest run', 'pnpm exec vitest run', 'node --version # && vitest run', '# node build.mjs && vitest run', 'node say.mjs "&& vitest run', "node say.mjs '' || vitest run", 'false && vitest run', 'node a.mjs $(node b.mjs) && vitest run'])('credits no job with the package script %j', (script) => {
    const running = () => jobsRunning(unit, invocationsOf(jobs, changedApi({ 'test:except-identity': script })), configOf);
    expect(running).toThrow('cannot tell which files this runs');
  });

  it('refuses to guess what a script of the root with lines runs', () => {
    const lines: Scripts = { ...scripts, root: { ...scripts.root, 'test:unit:api': 'pnpm --filter @neburyx/api test:except-identity\nnode --version' } };
    expect(() => invocationsOf({ only: ['pnpm test:unit:api'] }, lines)).toThrow('cannot tell which files this runs');
  });

  it('reads no command of its own in words in quotes', () => {
    expect(invocationsOf({ only: ['node say.mjs "&& pnpm test:unit:api"'] }, scripts)).toEqual([]);
  });

  it('credits a run beside words in quotes that hold what the shell would read as an operator', () => {
    const quoted = invocationsOf(jobs, changedApi({ 'test:except-identity': `node say.mjs "a; b || c # d" && vitest run --exclude '**/*.integration.test.ts'` }));
    expect(jobsRunning(unit, quoted, configOf)).toEqual(['unit']);
  });

  it('credits a run that another program stands before', () => {
    const without = invocationsOf(jobs, changedApi({ 'test:except-identity': 'pnpm build && node report.mjs && NODE_ENV=test vitest run' }));
    expect(jobsRunning(unit, without, configOf)).toEqual(['unit']);
  });

  it('does not count the job that runs the mutants, which runs the cases again', () => {
    const added = { ...jobs, [MUTATION_JOB]: ['pnpm test:unit:api'] };
    expect(jobsRunning(unit, invocationsOf(added, scripts), configOf)).toEqual(['unit']);
    expect(jobsRunning(unit, invocationsOf({ ...jobs, other: ['pnpm test:unit:api'] }, scripts), configOf)).toEqual(['unit', 'other']);
  });
});

describe('the words of the suite', () => {
  const filesIn = (folder: string) =>
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
      .filter((file) => !file.split(sep).includes('node_modules'));
  const identifiersIn = (folder: string) =>
    filesIn(folder)
      .flatMap((file) => {
        const found = privateIdentifierIn(readFileSync(join(folder, file), 'utf8'));
        return found === undefined ? [] : [`${file}: ${found}`];
      })
      .sort();
  const suite = join(root, 'tools/authorization-suite');

  it('hold no planning number and no coverage tag, in any file', () => {
    expect(filesIn(suite).length).toBeGreaterThan(10);
    expect(identifiersIn(suite)).toEqual([]);
  });

  it('are checked by something that finds one, in a file of any kind, and names the file', () => {
    const folder = mkdtempSync(join(tmpdir(), 'nbx-words-'));
    const planted = [['EP', '1'].join('-'), ['S', '9'].join('')];
    try {
      writeFileSync(join(folder, 'notes.yml'), `# see ${planted[0] ?? ''}\n`);
      writeFileSync(join(folder, 'recorded'), `see ${planted[1] ?? ''}\n`);
      expect(identifiersIn(folder)).toEqual([`notes.yml: ${planted[0] ?? ''}`, `recorded: ${planted[1] ?? ''}`]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
