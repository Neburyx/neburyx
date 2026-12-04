import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { parseLockfile } from '../../kit-artifacts/resolutions.mjs';
import { repoRoot } from './workspace.js';

const step = z.object({ uses: z.string().optional(), run: z.string().optional() });
const jobSchema = z.object({ needs: z.union([z.string(), z.array(z.string())]).optional(), steps: z.array(step) });
const workflowSchema = z.object({ on: z.unknown(), jobs: z.record(z.string(), jobSchema) });

/** The facts of the workflow and the scripts the checks of the pinned libraries rest on, read from files so that a fixture can change one. */
interface Inputs {
  readonly workflowText: string;
  readonly rootScripts: Readonly<Record<string, string>>;
  readonly packageScripts: Readonly<Record<string, string>>;
}

const TRIGGERS = { push: { branches: ['**'] }, pull_request: null };
const NAMES = (job: z.infer<typeof jobSchema>): (string | undefined)[] => job.steps.map((entry) => entry.uses?.split('@')[0] ?? entry.run);

/** Every way the workflow and the scripts can stop the job from running the suites, as one sentence each. */
function jobProblems(inputs: Inputs): string[] {
  const workflow = workflowSchema.parse(parse(inputs.workflowText));
  const problems: string[] = [];
  const job = workflow.jobs['kit-contracts'];
  if (job === undefined) problems.push('there is no job named kit-contracts');
  else {
    const needs = [job.needs ?? []].flat();
    if (!needs.includes('kit-artifacts')) problems.push('the job kit-contracts does not need kit-artifacts');
    const names = NAMES(job);
    const install = names.indexOf('pnpm install --frozen-lockfile');
    const check = names.indexOf('pnpm check:kit-contracts');
    if (install < 0 || check < 0 || install > check) problems.push('the job kit-contracts does not run pnpm install --frozen-lockfile before pnpm check:kit-contracts');
  }
  if (JSON.stringify(workflow.on) !== JSON.stringify(TRIGGERS)) problems.push('the triggers of the workflow are not push on every branch and pull request');
  const root = inputs.rootScripts['check:kit-contracts'] ?? '';
  if (!root.startsWith('pnpm build:deps && ') || !root.includes('--filter @neburyx/kit-artifacts test:kit-contracts')) problems.push('the root script check:kit-contracts does not build the dependencies and run test:kit-contracts of @neburyx/kit-artifacts');
  if (!root.endsWith(' && node tools/kit-artifacts/contracts/product-ports.mjs')) problems.push('the root script check:kit-contracts does not end with the run of the product port files');
  if (inputs.packageScripts['test:kit-contracts'] === undefined) problems.push('the package has no script test:kit-contracts');
  if (inputs.packageScripts['test:contract'] !== undefined) problems.push('the package has a script test:contract, which the contract job would run');
  return problems;
}

const read = (...path: string[]): string => readFileSync(join(repoRoot, ...path), 'utf8');
const scriptsOf = (...path: string[]): Record<string, string> => z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(read(...path, 'package.json'))).scripts;
const real = (): Inputs => ({ workflowText: read('.github', 'workflows', 'ci.yml'), rootScripts: scriptsOf(), packageScripts: scriptsOf('tools', 'kit-artifacts') });

describe('the named job of the pinned library suites', () => {
  it('is in the workflow and the scripts as the real tree has them', () => {
    expect(jobProblems(real())).toEqual([]);
  });

  it('fails when the job is missing, has no needs, installs after the check, or is changed in the triggers or the script chain', () => {
    const base = real();
    const without = base.workflowText.replace(/\n {2}# the suites the pinned[\s\S]*?pnpm check:kit-contracts\n/u, '\n');
    expect(jobProblems({ ...base, workflowText: without })).toContain('there is no job named kit-contracts');
    expect(jobProblems({ ...base, workflowText: base.workflowText.replace('    needs: kit-artifacts\n', '') })).toContain('the job kit-contracts does not need kit-artifacts');
    expect(jobProblems({ ...base, workflowText: base.workflowText.replace('      - run: pnpm check:kit-contracts', '      - run: pnpm check:kit-other') })).toContain('the job kit-contracts does not run pnpm install --frozen-lockfile before pnpm check:kit-contracts');
    expect(jobProblems({ ...base, workflowText: base.workflowText.replace("pull_request:\n", "pull_request:\n  schedule:\n    - cron: '0 3 * * *'\n") })).toContain('the triggers of the workflow are not push on every branch and pull request');
    expect(jobProblems({ ...base, rootScripts: { ...base.rootScripts, 'check:kit-contracts': 'pnpm build:deps' } })).toHaveLength(2);
    expect(jobProblems({ ...base, rootScripts: { ...base.rootScripts, 'check:kit-contracts': (base.rootScripts['check:kit-contracts'] ?? '').replace(' && node tools/kit-artifacts/contracts/product-ports.mjs', '') } })).toEqual(['the root script check:kit-contracts does not end with the run of the product port files']);
    expect(jobProblems({ ...base, packageScripts: { ...base.packageScripts, 'test:contract': 'vitest run' } })).toEqual(['the package has a script test:contract, which the contract job would run']);
    expect(jobProblems({ ...base, packageScripts: {} })).toEqual(['the package has no script test:kit-contracts']);
  });
});

describe('the package that holds the suites', () => {
  const packageRoot = ['tools', 'kit-artifacts'];

  it('leaves the folder out of its default test and runs it in its own command', () => {
    expect(read(...packageRoot, 'vitest.config.ts')).toContain("'contracts/**'");
    expect(read(...packageRoot, 'contracts', 'vitest.config.ts')).toContain("include: ['contracts/**/*.test.ts']");
    expect(scriptsOf(...packageRoot)['test']).toBe('vitest run');
  });

  it('has the folder in its type-check and in the Knip project list', () => {
    expect(z.object({ include: z.array(z.string()) }).parse(JSON.parse(read(...packageRoot, 'tsconfig.json'))).include).toContain('contracts');
    expect(read('knip.jsonc')).toContain('"contracts/**/*.{ts,mjs}"');
  });

  it('resolves the six direct packages to the vendored tarballs that the checksums file lists', () => {
    const listed = read('vendor', 'neburyx-kit', 'checksums.txt').split('\n').filter((line) => line !== '' && !line.startsWith('#')).map((line) => line.split(/\s+/u)[1] ?? '');
    const importer = parseLockfile(read('pnpm-lock.yaml')).importers.get('tools/kit-artifacts');
    const kit = [...(importer?.dependencies ?? [])].filter(([name]) => name.startsWith('@neburyx-kit/'));
    expect(kit.map(([name]) => name).sort()).toEqual(['@neburyx-kit/agent-kit', '@neburyx-kit/contracts', '@neburyx-kit/evals', '@neburyx-kit/grounded-answers', '@neburyx-kit/llm-providers', '@neburyx-kit/llm-runtime']);
    for (const [name, dependency] of kit) {
      const file = /^file:vendor\/neburyx-kit\/(neburyx-kit-[a-z-]+-\d+\.\d+\.\d+\.tgz)/u.exec(dependency.version)?.[1];
      expect(file, `${name} resolves to a vendored tarball`).toBeDefined();
      expect(listed, `${name} is in the checksums file`).toContain(file);
    }
  });
});

describe('the product port files', () => {
  const FILES = ['ee/ai-runtime/src/text-model.conformance.test.ts', 'ee/ai-runtime/src/local-text-model.conformance.test.ts', 'ee/ask/src/model-ports.conformance.test.ts'];

  it('exist, and stay in the default pass of the unit tests of their packages', () => {
    for (const file of FILES) expect(() => read(...file.split('/'))).not.toThrow();
    expect(scriptsOf('ee', 'ai-runtime')['test']).toMatch(/^vitest run /u);
    expect(scriptsOf('ee', 'ask')['test']).toMatch(/^vitest run --passWithNoTests/u);
    expect(read('ee', 'ask', 'vitest.config.ts').includes('exclude')).toBe(false);
  });
});

const ALLOWLIST = 'src/assistant/tool-allowlist.test.ts';

/** What stops the allowlist test from running in the default pass or under each of the two packs: the problems of a test script, one sentence each. */
function allowlistProblems(script: string): string[] {
  const segments = script.split('&&').map((part) => part.trim());
  const problems: string[] = [];
  if (segments[0] !== 'vitest run --passWithNoTests') problems.push('the default pass names a file or leaves one out');
  for (const pack of ['banking-fraud', 'insurance-claims']) {
    const runs = segments.filter((part) => part.startsWith(`NEBURYX_TEST_PACK=${pack} vitest run `));
    if (runs.length !== 1) problems.push(`the script does not run once under the pack ${pack}`);
    else if (!runs[0]?.split(/\s+/u).includes(ALLOWLIST)) problems.push(`the run under the pack ${pack} does not name ${ALLOWLIST}`);
  }
  return problems;
}

describe('the allowlist test of the Assistant', () => {
  const script = scriptsOf('ee', 'ask')['test'] ?? '';

  it('runs in the default pass and under each pack, as the real script has it, and the default config leaves no file out', () => {
    expect(allowlistProblems(script)).toEqual([]);
    expect(read('ee', 'ask', 'vitest.config.ts')).not.toContain('exclude');
    expect(read('ee', 'ask', ...ALLOWLIST.split('/'))).toContain('ALLOWED_TOOL_NAMES');
  });

  it('is found missing when the default pass names files, a pack run is gone, or a pack run lacks the path', () => {
    expect(allowlistProblems(script.replace('vitest run --passWithNoTests', 'vitest run src/other.test.ts'))).toEqual(['the default pass names a file or leaves one out']);
    expect(allowlistProblems(script.replace('NEBURYX_TEST_PACK=insurance-claims', 'NEBURYX_TEST_PACK=other'))).toEqual(['the script does not run once under the pack insurance-claims']);
    expect(allowlistProblems(script.replaceAll(ALLOWLIST, 'src/other.test.ts'))).toEqual([`the run under the pack banking-fraud does not name ${ALLOWLIST}`, `the run under the pack insurance-claims does not name ${ALLOWLIST}`]);
  });

  it('is reached by the unit job: its rest group runs the test script of every package but the web client, the API and the root', () => {
    const ci = workflowSchema.parse(parse(read('.github', 'workflows', 'ci.yml')));
    expect(ci.jobs['unit']?.steps.at(-1)?.run).toBe('pnpm test:unit:${{ matrix.group }}');
    expect(scriptsOf()['test:unit:rest']).toBe('pnpm build:deps && pnpm --workspace-concurrency=1 --fail-if-no-match --filter "!@neburyx/web" --filter "!@neburyx/api" --filter "!neburyx" test');
  });
});

describe('the page about the kit artifacts', () => {
  const page = read('docs', 'kit-artifacts.md');

  it('names only project scripts that exist in the root package.json', () => {
    const named = [...page.matchAll(/`pnpm (check:[a-z-]+)`/gu)].map((match) => match[1] ?? '');
    expect(named).toEqual(expect.arrayContaining(['check:kit-artifacts', 'check:kit-licences', 'check:kit-contracts']));
    for (const name of named) expect(Object.keys(scriptsOf()), name).toContain(name);
  });

  it('holds no private identifier and no run evidence', () => {
    expect(page).not.toMatch(/\bEP-\d|\bSB\d|\bDK\d/u);
  });
});
