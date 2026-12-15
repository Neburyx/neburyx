import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CASES, SCREENS } from './cases.ts';
import { CI_COMMAND, parseRegister, problems, readRegister, RUN_BY_THE_COMMAND, type Register, type Surroundings } from './register.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const text = (file: string) => readFileSync(resolve(root, file), 'utf8');
const json = (file: string) => JSON.parse(text(file)) as { scripts: Record<string, string> };
const workflow = parse(text('.github/workflows/ci.yml')) as { jobs: Record<string, { steps: { run?: string }[] }> };
const ciRuns = Object.values(workflow.jobs).flatMap((job) => job.steps.flatMap((step) => step.run ?? []));
/** Every command any workflow of the repository runs: CI, the release and the nightly runs. */
const workflowRuns = readdirSync(resolve(root, '.github/workflows'))
  .filter((file) => file.endsWith('.yml'))
  .flatMap((file) => Object.values((parse(text(`.github/workflows/${file}`)) as { jobs?: Record<string, { steps?: { run?: string }[] }> }).jobs ?? {}).flatMap((job) => (job.steps ?? []).flatMap((step) => step.run ?? [])));

describe('the register of the identity cases', () => {
  it('holds every case, each proved by a test the command runs or marked pending', () => {
    expect(problems(readRegister(), { cases: CASES, screens: SCREENS, ciRuns, read: (file) => (existsSync(resolve(root, file)) ? text(file) : undefined) })).toEqual([]);
  });

  it('holds no planning identifier anywhere', () => {
    expect(/\b(EP|F|B|OD|Q)-\d+\b/.exec(readFileSync(new URL('../README.md', import.meta.url), 'utf8'))).toBeNull();
  });
});

describe('the check of the register', () => {
  const entry = { name: 'A', mode: 'both', file: 'services/api/src/identity/a.test.ts', title: 'does the thing' };
  const sound: Register = { proved: [entry], oncePerEpic: [], pending: [] };
  const surroundings: Surroundings = { cases: ['A'], ciRuns: [CI_COMMAND], read: () => "  it('does the thing', () => {});\n" };
  const found = (register: Register, changed: Partial<Surroundings> = {}) => problems(register, { ...surroundings, ...changed });
  const once = { ...entry, file: 'tools/x/a.keycloak.test.ts', run: '2026-01-02, commit abc1234, image quay.io/x:26.0' };

  it('accepts a recorded run with more than one image, and refuses one with none', () => {
    const several = { ...once, run: '2026-01-02, commit abc1234, images quay.io/x:26.0, postgres:17' };
    expect(found({ proved: [], oncePerEpic: [several], pending: [] }, { ciRuns: [] })).toEqual([]);
    expect(found({ proved: [], oncePerEpic: [{ ...once, run: '2026-01-02, commit abc1234, images' }], pending: [] }, { ciRuns: [] })).toEqual([expect.stringContaining('has no recorded run')]);
  });

  it('accepts a sound register', () => {
    expect(found(sound)).toEqual([]);
    expect(found({ proved: [], oncePerEpic: [once], pending: [] }, { ciRuns: [] })).toEqual([]);
  });

  it.each<[string, Register, Partial<Surroundings>, string]>([
    ['a test that does not exist', { ...sound, proved: [{ ...entry, title: 'does something else' }] }, {}, '"A" names a test'],
    ['a name only a comment holds', sound, { read: () => '// does the thing\n' }, 'does not declare'],
    ['a skipped test', sound, { read: () => "it.skip('does the thing', () => {});\n" }, 'does not declare'],
    ['a file that does not exist', sound, { read: () => undefined }, 'does not exist'],
    ['a file the command does not run', { ...sound, proved: [{ ...entry, file: 'services/api/src/app.test.ts' }] }, {}, '"A" names a file the command does not run'],
    ['a command no CI job runs', sound, { ciRuns: ['pnpm test:unit:api'] }, 'no CI job'],
    ['a run against the real provider counted as run by the command', { ...sound, proved: [{ ...entry, file: 'services/api/src/identity/a.keycloak.test.ts' }] }, {}, '"A" names a file the command does not run'],
    ['a once-per-epic entry with no recorded run', { proved: [], oncePerEpic: [{ ...once, run: 'run by hand' }], pending: [] }, {}, '"A" has no recorded run'],
    ['a case with no row', sound, { cases: ['A', 'B'] }, '"B" has no row'],
    ['a row for no listed case', sound, { cases: [] }, '"A" is not a listed case'],
    ['an unknown mode', { ...sound, proved: [{ ...entry, mode: 'sometimes' }] }, {}, '"A" has no mode'],
    ['a pending entry that names nothing', { proved: [], oncePerEpic: [], pending: [{ name: 'A', mode: 'both', missing: '' }] }, {}, '"A" is pending with nothing named'],
    ['a pending entry that names a planning identifier', { proved: [], oncePerEpic: [], pending: [{ name: 'A', mode: 'both', missing: ['EP', '1'].join('-') }] }, {}, '"A" names a planning identifier'],
  ])('reports %s', (_case, register, changed, words) => {
    expect(found(register, changed)).toEqual(expect.arrayContaining([expect.stringContaining(words)]));
  });

  it('accepts the title under a table of cases written over several lines, of tests that run', () => {
    const table = (opener: string) => `  ${opener}([\n    ['a'],\n  ] as const)('does the thing', () => {});\n`;
    expect(found(sound, { read: () => table('it.each') })).toEqual([]);
    for (const opener of ['it.skip.each', 'describe.each']) expect(found(sound, { read: () => table(opener) }), opener).toEqual([expect.stringContaining('names a test')]);
  });

  it('refuses a row of the wrong width and a missing section', () => {
    expect(() => parseRegister('## Proved\n\n| a |\n|---|\n| only |\n')).toThrow('4 cells');
    expect(() => parseRegister('nothing')).toThrow('no section');
  });
});

describe('the check of the screens', () => {
  const file = 'tools/ux/tests/identity-menu.spec.ts';
  const screen = { name: 'S', mode: 'both', file, title: 'opens the menu' };
  const register: Register = { proved: [], oncePerEpic: [], pending: [], screens: [screen], pendingScreens: [] };
  const body = "test('opens the menu', async ({ page }) => {\n  await expectInsideViewport(page, {});\n  await expectFocusVisible(page);\n});\n";
  const widths = "export const WIDTH_DEPENDENT = [\n  'identity-menu.spec.ts',\n];\n";
  const read = (source: string) => (name: string) => (name === file ? source : name === 'tools/ux/src/widths.ts' ? widths : undefined);
  const found = (changed: Partial<Surroundings> & { register?: Register }) => problems(changed.register ?? register, { cases: [], screens: ['S'], ciRuns: [], read: read(body), ...changed });

  it('accepts a screen whose test checks both', () => {
    expect(found({})).toEqual([]);
  });

  it.each<[string, Partial<Surroundings> & { register?: Register }, string]>([
    ['a listed screen with no row', { screens: ['S', 'T'] }, 'the screen "T" has no row'],
    ['a row for no listed screen', { screens: [] }, '"S" is not a listed screen'],
    ['a spec outside the list of those that run at both widths', { read: (name) => (name === file ? body : "export const WIDTH_DEPENDENT = [];\n") }, 'does not run at both widths'],
    ['a file that is no spec of sign-in', { register: { ...register, screens: [{ ...screen, file: 'tools/ux/tests/other.spec.ts' }] } }, 'does not run at both widths'],
    ['a test with no check that nothing is cut off', { read: read(body.replace('expectInsideViewport(', 'other(')) }, 'does not call expectInsideViewport'],
    ['a check named only in a comment', { read: read(body.replace('  await expectFocusVisible(page);', '  // await expectFocusVisible(page);')) }, 'does not call expectFocusVisible'],
    ['a check named only in a block comment', { read: read(body.replace('  await expectFocusVisible(page);', '  /* await expectFocusVisible(page); */')) }, 'does not call expectFocusVisible'],
    ['a check named only in a string', { read: read(body.replace('  await expectFocusVisible(page);', "  const note = 'await expectFocusVisible(page)';")) }, 'does not call expectFocusVisible'],
    ['a check that is not awaited', { read: read(body.replace('await expectInsideViewport(', 'void expectInsideViewport(')) }, 'does not call expectInsideViewport'],
    ['a test with no check that the focus is drawn', { read: read(body.replace('expectFocusVisible(', 'other(')) }, 'does not call expectFocusVisible'],
    ['a check that belongs to the next test', { read: read(body.replace('expectFocusVisible(page);\n', '') + "test('next', () => {\n  expectFocusVisible(page);\n});\n") }, 'does not call expectFocusVisible'],
    ['a test the file does not declare', { read: read(body.replace('opens the menu', 'other')) }, 'does not declare'],
    ['a file that does not exist', { read: (name) => (name === file ? undefined : widths) }, 'does not exist'],
    ['a pending screen that names nothing', { register: { ...register, screens: [], pendingScreens: [{ name: 'S', mode: 'both', missing: '' }] } }, 'pending with nothing named'],
  ])('reports %s', (_case, changed, words) => {
    expect(found(changed)).toEqual(expect.arrayContaining([expect.stringContaining(words)]));
  });
});

describe('what the command runs', () => {
  const rootScript = json('package.json').scripts['test:identity'] ?? '';

  it('is the three test sets the check believes in', async () => {
    expect(rootScript).toContain('--filter @neburyx/ee-auth test');
    expect(rootScript).toContain('--filter @neburyx/api test:identity');
    expect(rootScript).toContain('--filter @neburyx/ux-tests test:identity');
    expect(rootScript).toContain('--filter @neburyx/identity-suite pending');
    expect(json('services/api/package.json').scripts['test:identity']).toBe('vitest run --config vitest.identity.config.ts');
    expect(text('services/api/vitest.identity.config.ts')).toContain("include: ['src/identity/**/*.test.ts']");
    const suffixes = (config: string) => [...text(config).matchAll(/'\*\*\/\*\.([a-z0-9]+)\.test\.ts'/g)].map((match) => match[1]).sort();
    expect(suffixes('services/api/vitest.identity.config.ts')).toEqual(suffixes('services/api/vitest.config.ts').filter((kind) => kind !== 'integration'));
    expect(json('tools/ux/package.json').scripts['test:identity']).toContain('tests/identity-');
    expect(RUN_BY_THE_COMMAND).toHaveLength(3);
  });

  it('leaves the run against a real identity provider to the person who closes the epic', () => {
    expect(json('package.json').scripts['test:identity:keycloak']).toContain('--filter @neburyx/api test:identity:keycloak');
    expect(json('services/api/package.json').scripts['test:identity:keycloak']).toBe('vitest run --config vitest.keycloak.config.ts');
    for (const config of ['services/api/vitest.config.ts', 'services/api/vitest.identity.config.ts']) expect(text(config), config).toContain("'**/*.keycloak.test.ts'");
    // what every workflow runs, and what every other test command runs, followed through the root scripts each of them calls
    const scripts = json('package.json').scripts;
    const reached = (command: string, seen = new Set<string>()): string[] => [
      command,
      ...[...command.matchAll(/\bpnpm (?:run )?([\w:-]+)/g)].flatMap(([, name = '']) => (seen.has(name) || scripts[name] === undefined ? [] : reached(scripts[name], seen.add(name)))),
    ];
    const run = [...workflowRuns, 'pnpm test', 'pnpm test:integration', 'pnpm test:identity'].flatMap((command) => reached(command));
    expect(run).toContain(scripts['test:identity']);
    expect(run.filter((command) => command.includes('keycloak'))).toEqual([]);
  });

  it('leaves the two paths in a real browser to the person who closes the epic', () => {
    expect(json('package.json').scripts['test:identity:paths']).toContain('--filter @neburyx/api test:identity:paths');
    expect(json('services/api/package.json').scripts['test:identity:paths']).toBe('vitest run --config vitest.paths.config.ts');
    expect(text('services/api/vitest.paths.config.ts')).toContain("include: ['src/**/*.paths.test.ts']");
    for (const config of ['services/api/vitest.config.ts', 'services/api/vitest.identity.config.ts']) expect(text(config), config).toContain("'**/*.paths.test.ts'");
    const scripts = json('package.json').scripts;
    const reached = (command: string, seen = new Set<string>()): string[] => [
      command,
      ...[...command.matchAll(/\bpnpm (?:run )?([\w:-]+)/g)].flatMap(([, name = '']) => (seen.has(name) || scripts[name] === undefined ? [] : reached(scripts[name], seen.add(name)))),
    ];
    const run = [...workflowRuns, 'pnpm test', 'pnpm test:integration', 'pnpm test:identity'].flatMap((command) => reached(command));
    expect(run.filter((command) => command.includes('identity:paths'))).toEqual([]);
    expect(RUN_BY_THE_COMMAND.some((pattern) => pattern.test('services/api/src/identity/identity.paths.test.ts'))).toBe(false);
  });

  it('is left out of the jobs that would run it a second time', () => {
    const scripts = json('package.json').scripts;
    expect(scripts['test:unit:api']).toContain('test:except-identity');
    expect(scripts['test:unit:rest']).toContain('--filter "!@neburyx/ee-auth"');
    expect(scripts['test:integration']).toContain('test:integration:except-identity');
    for (const name of ['test:except-identity', 'test:integration:except-identity']) expect(json('services/api/package.json').scripts[name]).toContain("--exclude 'src/identity/**'");
    expect(workflow.jobs['ux']?.steps.some((step) => (step as { env?: Record<string, string> }).env?.['NBX_UX_WITHOUT_IDENTITY'] === '1')).toBe(true);
  });
});
