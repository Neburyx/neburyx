import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EGRESS_FOLDER, EGRESS_PACKAGE, EXPECTED_CASES, egressProblems } from './tracing-egress-ci.js';
import { repoRoot } from './workspace.js';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const TEST_SCRIPT = 'vitest run --passWithNoTests && NEBURYX_TEST_PACK=one vitest run src/assistant/other.test.ts';
const GROUP_SCRIPTS = {
  'test:unit:web': 'pnpm --filter @neburyx/web test',
  'test:unit:api': 'pnpm --filter @neburyx/api test',
  'test:unit:rest': 'pnpm --filter "!@neburyx/web" --filter "!@neburyx/api" --filter "!neburyx" test',
};

const write = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

/** The source of one egress file: a group per suite name and a case per recorded name, using the globals of the runner. */
function sourceOf(file: string, replace: Record<string, string> = {}, mark: Record<string, string> = {}): string {
  const suites = new Map<string, string[]>();
  for (const full of EXPECTED_CASES[file] ?? []) {
    const [suite = '', ...rest] = full.split(' > ');
    suites.set(suite, [...(suites.get(suite) ?? []), rest.join(' > ')]);
  }
  return [...suites]
    .map(([suite, names]) => `describe(${JSON.stringify(suite)}, () => {\n${names.map((name) => `  it${mark[`${suite} > ${name}`] ?? ''}(${JSON.stringify(replace[`${suite} > ${name}`] ?? name)}, () => {});`).join('\n')}\n});`)
    .join('\n');
}

interface FixtureOptions {
  readonly groups?: string[];
  readonly unitStep?: string;
  readonly testScript?: string;
  readonly config?: string;
  readonly omit?: string;
  readonly replace?: { file: string; from: string; to: string };
  readonly mark?: { file: string; name: string; how: string };
  readonly noGroupScript?: boolean;
  readonly restScript?: string;
  readonly jobExtra?: string;
  readonly matrixExtra?: string;
}

/** A small tree with the shape of the workspace: the CI unit job, the root scripts, one package at `ee/ask` that holds the four egress files. */
function fixture(options: FixtureOptions = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'egress-ci-'));
  made.push(root);
  const groups = options.groups ?? ['web', 'api', 'rest'];
  write(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - ee/*\n');
  write(join(root, 'package.json'), JSON.stringify({ name: 'neburyx', scripts: options.noGroupScript === true ? {} : { ...GROUP_SCRIPTS, ...(options.restScript === undefined ? {} : { 'test:unit:rest': options.restScript }) } }));
  write(join(root, '.github', 'workflows', 'ci.yml'), `jobs:\n  unit:\n${options.jobExtra ?? ''}    strategy:\n      matrix:\n        group: [${groups.join(', ')}]\n${options.matrixExtra ?? ''}    steps:\n      - run: ${options.unitStep ?? 'pnpm test:unit:${{ matrix.group }}'}\n`);
  const pkg = join(root, 'ee', 'ask');
  write(join(pkg, 'package.json'), JSON.stringify({ name: EGRESS_PACKAGE, scripts: { test: options.testScript ?? TEST_SCRIPT } }));
  if (options.config !== undefined) write(join(pkg, 'vitest.config.mjs'), options.config);
  write(join(pkg, EGRESS_FOLDER, 'other.test.ts'), "it('other', () => {});\n");
  for (const file of Object.keys(EXPECTED_CASES)) {
    if (file === options.omit) continue;
    const replace = options.replace?.file === file ? { [options.replace.from]: options.replace.to } : {};
    const mark = options.mark?.file === file ? { [options.mark.name]: options.mark.how } : {};
    write(join(pkg, EGRESS_FOLDER, file), sourceOf(file, replace, mark));
  }
  return root;
}

const FIRST = 'tracing-egress.test.ts';
const firstCase = (EXPECTED_CASES[FIRST] ?? [])[1] ?? '';

describe('the egress suites as a checked CI group', () => {
  it('finds the four files of the real tree, each with every recorded case in what the package\'s test command lists, in a group CI runs', () => {
    expect(egressProblems(repoRoot)).toEqual([]);
    for (const file of Object.keys(EXPECTED_CASES)) expect(readFileSync(join(repoRoot, 'ee', 'ask', EGRESS_FOLDER, file), 'utf8').length).toBeGreaterThan(0);
  });

  it('passes on a fixture tree that holds the four files in a group CI runs', () => {
    expect(egressProblems(fixture())).toEqual([]);
  });

  it('fails and names a file that is missing', () => {
    const problems = egressProblems(fixture({ omit: 'tracing-egress.unguarded.test.ts' }));
    expect(problems.filter((problem) => problem.includes('tracing-egress.unguarded.test.ts: the file is missing'))).toHaveLength(1);
  });

  it.each([
    ['it.skip', '.skip'],
    ['it.todo', '.todo'],
    ['xit', 'x'],
  ])('fails and names the file and the case when a case is %s', (_name, how) => {
    const root = fixture({ mark: { file: FIRST, name: firstCase, how: how === 'x' ? '' : how } });
    if (how === 'x') {
      const path = join(root, 'ee', 'ask', EGRESS_FOLDER, FIRST);
      writeFileSync(path, readFileSync(path, 'utf8').replace('  it(', '  xit('));
    }
    const problems = egressProblems(root);
    expect(problems.some((problem) => problem.startsWith(`${EGRESS_FOLDER}/${FIRST}: line `) && problem.includes('skipped, todo'))).toBe(true);
  });

  it('fails and names the file when a group is skipped', () => {
    const root = fixture();
    const path = join(root, 'ee', 'ask', EGRESS_FOLDER, FIRST);
    writeFileSync(path, readFileSync(path, 'utf8').replace('describe(', 'describe.skip('));
    expect(egressProblems(root).some((problem) => problem.startsWith(`${EGRESS_FOLDER}/${FIRST}: line `))).toBe(true);
  });

  it('fails and names the file and the case when a required case is replaced by another and the count is unchanged', () => {
    const replacement = firstCase.replace('switch off', 'switch whatever');
    const problems = egressProblems(fixture({ replace: { file: FIRST, from: firstCase, to: replacement } }));
    expect(problems).toEqual([`${EGRESS_FOLDER}/${FIRST}: the listing lacks the case "${firstCase}"`]);
  });

  it('fails and names the package when no group CI runs selects it', () => {
    expect(egressProblems(fixture({ groups: ['web', 'api'] })).some((problem) => problem.startsWith(`${EGRESS_PACKAGE}: no group`))).toBe(true);
  });

  it('fails and names the package when the unit job no longer ends with the script of its group', () => {
    expect(egressProblems(fixture({ unitStep: 'echo nothing' })).some((problem) => problem.startsWith(`${EGRESS_PACKAGE}: no group`))).toBe(true);
  });

  it('fails and names the package when no root script selects it', () => {
    const root = fixture({ noGroupScript: true });
    expect(egressProblems(root).some((problem) => problem.startsWith(`${EGRESS_PACKAGE}: no group`))).toBe(true);
  });

  it('fails and names the file when the package stays in group rest but its test command excludes it', () => {
    const root = fixture({ testScript: 'vitest run --exclude src/assistant/tracing-egress.unguarded.test.ts' });
    const problems = egressProblems(root);
    expect(problems).toEqual([`${EGRESS_FOLDER}/tracing-egress.unguarded.test.ts: no command of the package's test script lists a case of the file`]);
  });

  it('fails and names the file when the test command narrows the files it runs to others', () => {
    const problems = egressProblems(fixture({ testScript: 'vitest run src/assistant/other.test.ts' }));
    expect(problems.filter((problem) => problem.includes('no command of the package'))).toHaveLength(4);
  });

  it.each([
    ['a negative filter', 'pnpm --filter "!@neburyx/web" --filter "!@neburyx/ee-ask" test'],
    ['a positive and a negative filter of the package', 'pnpm --filter @neburyx/ee-ask --filter \'!@neburyx/ee-ask\' test'],
    ['a positive filter of another package', 'pnpm --filter=@neburyx/web test'],
  ])('fails and names the package when group rest leaves it out with %s', (_name, script) => {
    expect(egressProblems(fixture({ restScript: script })).some((problem) => problem.startsWith(`${EGRESS_PACKAGE}: no group`))).toBe(true);
  });

  it.each([
    ['the job has a condition', { jobExtra: "    if: github.event_name == 'push'\n" }],
    ['the matrix excludes the group', { matrixExtra: '        exclude:\n          - group: rest\n' }],
  ])('fails and names the package when %s', (_name, extra) => {
    expect(egressProblems(fixture(extra)).some((problem) => problem.startsWith(`${EGRESS_PACKAGE}: no group`))).toBe(true);
  });

  it('fails and names the file when its vitest config excludes it', () => {
    const problems = egressProblems(fixture({ config: "export default { test: { exclude: ['**/tracing-egress.unguarded.test.ts'] } };\n" }));
    expect(problems).toEqual([`${EGRESS_FOLDER}/tracing-egress.unguarded.test.ts: no command of the package's test script lists a case of the file`]);
  });

  it.each([
    ['it.only', (text: string) => text.replace('  it(', '  it.only(')],
    ['a skipped each', (text: string) => text.replace('  it(', "  it.each([1]).skip(")],
    ['it.fails', (text: string) => text.replace('  it(', '  it.fails(')],
    ['the skip option', (text: string) => text.replace(/  it\((.*), \(\) => \{\}\);/u, '  it($1, { skip: true }, () => {});')],
  ])('fails and names the file for %s', (_name, change) => {
    const root = fixture();
    const path = join(root, 'ee', 'ask', EGRESS_FOLDER, 'tracing-opt-in.test.ts');
    writeFileSync(path, change(readFileSync(path, 'utf8')));
    expect(egressProblems(root).some((problem) => problem.startsWith(`${EGRESS_FOLDER}/tracing-opt-in.test.ts: line `))).toBe(true);
  });

  it('does not read a comment that mentions a skip', () => {
    const root = fixture();
    const path = join(root, 'ee', 'ask', EGRESS_FOLDER, 'tracing-opt-in.test.ts');
    writeFileSync(path, `// it.skip is not used here\n${readFileSync(path, 'utf8')}`);
    expect(egressProblems(root)).toEqual([]);
  });

  it('fails when the test script runs no vitest command', () => {
    expect(egressProblems(fixture({ testScript: 'node check.js' }))).toEqual([`${EGRESS_PACKAGE}: the test script runs no vitest command`]);
  });
});
