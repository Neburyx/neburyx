import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

/** The package whose tests hold the egress suites, and the folder of them inside it. */
export const EGRESS_PACKAGE = '@neburyx/ee-ask';
export const EGRESS_FOLDER = 'src/assistant';

const PREFIX = ' > ';
const ACTIVE = 'an assistant turn that sends no trace';
const FULL = 'a full assistant turn with the tracing and logging variables set';
const RECORDER = 'the recorder of the egress turn';
const SAME = 'the same turn with the suppression bypassed';
const OPT_IN = 'an assistant turn with the opt-in';

/**
 * The cases each egress file must list, by the full name the JSON listing of Vitest gives (the suites joined with " > ", a parameterised case under its template).
 * The list is written out so that a case replaced by another with the same count is seen; a case added to a file is added here in the same change.
 */
export const EXPECTED_CASES: Readonly<Record<string, readonly string[]>> = {
  'tracing.test.ts': [
    `${ACTIVE}${PREFIX}makes no request to any host, with the setting off, though the variables are set`,
    `${ACTIVE}${PREFIX}makes none when the variables are set after the start, with the setting off`,
    `${ACTIVE}${PREFIX}makes none when the setting is on but the operator has set no variables`,
    `${ACTIVE}${PREFIX}makes none when the setting is on and the endpoint is not set, whatever else is`,
    `${ACTIVE}${PREFIX}makes none when only the older LANGCHAIN_* names are set, even with the setting on`,
  ],
  'tracing-opt-in.test.ts': [
    `${OPT_IN}${PREFIX}uploads the trace, with the question in it, to the endpoint the operator named and to no other host; the control that shows the cases of the other file could have failed`,
    `${OPT_IN}${PREFIX}carries the application's own result of an accepted answer in the trace, never the library's acceptance text`,
  ],
  'tracing-egress.test.ts': [
    `${FULL}${PREFIX}all variables set, switch absent: answers through the read and the answer tool, sends no request and logs no payload`,
    `${FULL}${PREFIX}all variables set, switch off: the same`,
    `${FULL}${PREFIX}all variables set after the host applied its setting and before the turn: the same`,
    `${FULL}${PREFIX}LANGSMITH_* variables only, switch absent: the same`,
    `${FULL}${PREFIX}LANGCHAIN_* variables only, switch absent: the same`,
    `${FULL}${PREFIX}LANGCHAIN_VERBOSE alone, switch absent: the same`,
    `${FULL}${PREFIX}the LANGSMITH_* names in lower case, switch absent: the same`,
    `${FULL}${PREFIX}an unsupported name of the family with the supported ones, switch absent: the same`,
    `${FULL}${PREFIX}a variable set at the library clear, with the host setting applied: only the library clear stands in the way, and the turn is still silent`,
    `${RECORDER}${PREFIX}records one call through each door and one write through each logging path, rejects the fetch and refuses the others`,
    `${RECORDER}${PREFIX}puts back the stubs, the variables, the switch and both guards when the turn ends, also when it throws`,
    `${RECORDER}${PREFIX}carries each marker in what the turn handled, so that silence is not a turn without payloads`,
  ],
  'tracing-egress.unguarded.test.ts': [
    `${SAME}${PREFIX}traces: with both clears bypassed the turn answers, a request goes to the endpoint named, and every marker is logged`,
    `${SAME}${PREFIX}is caught by both shared assertions, each of which throws on that record`,
    `${SAME}${PREFIX}traces with only the library clear bypassed at the turn start: the product clear alone does not stop a variable set after it`,
  ],
};

interface ListedCase {
  /** The path of the file relative to the package folder. */
  readonly file: string;
  readonly name: string;
}

/** Lists the cases one `vitest run` command of the package would collect, without running any of them. */
export type Lister = (packageDir: string, args: readonly string[], env: Readonly<Record<string, string>>) => readonly ListedCase[];

const listingSchema = z.array(z.object({ file: z.string(), name: z.string() }));

/** The pinned Vitest of this package, the one every package of the workspace pins. */
const vitestListing: Lister = (packageDir, args, env) => {
  const bin = join(createRequire(import.meta.url).resolve('vitest/package.json'), '..', 'vitest.mjs');
  // allowOnly: under CI the runner refuses a file with `.only` and exits non-zero, which would hide the file; the listing still collects it so the checker can name it
  // the format flag is last: put before a file filter it would take the filter as the file to write the listing to
  const run = spawnSync(process.execPath, [bin, 'list', ...args, '--globals', '--allowOnly', '--json'], { cwd: packageDir, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`vitest list failed in ${packageDir}: ${`${run.stderr}\n${run.error?.message ?? ''}\n${run.stdout}`.trim().split('\n').filter((line) => line.trim() !== '').slice(0, 5).join(' | ')}`);
  return listingSchema.parse(JSON.parse(run.stdout)).map((entry) => ({ file: relative(realpathSync(packageDir), entry.file), name: entry.name }));
};

/** A line that marks a case or a group as skipped, todo, the only one to run or expected to fail, in the forms the runner has (a modifier, `x`-prefixed names, the `skip` option, `.each(...)` before a modifier). Comment lines are not read. */
const MODIFIED = /\b(?:it|test|describe|suite)\b[^\n]*\.(?:skip|todo|only|fails)\b/u;
const SKIPPED = /\bx(?:it|test|describe)\b|\{\s*(?:skip|todo)\s*:\s*true/u;
const isComment = (line: string): boolean => /^\s*(?:\/\/|\/\*|\*)/u.test(line);
const markedOut = (line: string): boolean => !isComment(line) && (MODIFIED.test(line) || SKIPPED.test(line));
const NAMED = /\b(?:it|test|describe)(?:\.[A-Za-z]+)*\(\s*(['"`])((?:\\.|(?!\1).)*)\1/u;

const rootScripts = (root: string): Record<string, string> => z.object({ scripts: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))).scripts;
const packageSchema = z.object({ name: z.string(), scripts: z.record(z.string(), z.string()).optional() });

function packagesOf(root: string): { readonly name: string; readonly dir: string; readonly test: string | undefined }[] {
  const globs = z.object({ packages: z.array(z.string()) }).parse(parse(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))).packages;
  return globs.flatMap((glob) => {
    const parent = join(root, glob.replace(/\/\*$/u, ''));
    if (!existsSync(parent)) return [];
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(parent, entry.name, 'package.json')))
      .map((entry) => {
        const dir = join(parent, entry.name);
        const pkg = packageSchema.parse(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')));
        return { name: pkg.name, dir, test: pkg.scripts?.['test'] };
      });
  });
}

const unitJobSchema = z.object({
  if: z.unknown().optional(),
  'continue-on-error': z.unknown().optional(),
  strategy: z.object({ matrix: z.object({ group: z.array(z.string()), exclude: z.array(z.record(z.string(), z.string())).optional() }) }),
  steps: z.array(z.object({ run: z.string().optional(), if: z.unknown().optional(), 'continue-on-error': z.unknown().optional() })),
});

/** The groups of the unit job that CI starts: the matrix, less its exclusions, when the job and its last step (the script of the group) have no condition and may not fail silently. */
function groupsRunByCi(root: string): string[] {
  const unit = z.object({ jobs: z.object({ unit: unitJobSchema }) }).parse(parse(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8'))).jobs.unit;
  const last = unit.steps.at(-1);
  if (last?.run !== 'pnpm test:unit:${{ matrix.group }}') return [];
  if ([unit.if, unit['continue-on-error'], last.if, last['continue-on-error']].some((value) => value !== undefined)) return [];
  const excluded = (unit.strategy.matrix.exclude ?? []).flatMap((entry) => (entry['group'] === undefined ? [] : [entry['group']]));
  return unit.strategy.matrix.group.filter((group) => !excluded.includes(group));
}

/** The names a script's `--filter` flags take (`--filter x`, `--filter=x`, `-F x`, either quote); a name that holds a glob, a path or `...` is not resolved and fails the check as unknown. */
function filtersOf(script: string): string[] {
  return [...script.matchAll(/(?:--filter|-F)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/gu)].map((match) => match[1] ?? match[2] ?? match[3] ?? '');
}

/** The packages a group's root script selects, as pnpm does: those the positive filters name (every package when there is none) less those the negative filters name. */
function packagesOfGroup(script: string, names: readonly string[]): string[] {
  if (script === '') return [];
  const filters = filtersOf(script);
  const left = filters.filter((filter) => filter.startsWith('!')).map((filter) => filter.slice(1));
  const taken = filters.filter((filter) => !filter.startsWith('!'));
  return (taken.length > 0 ? taken : [...names]).filter((name) => !left.includes(name));
}

interface Segment {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** The `vitest run` commands of a test script, written as the package's own is: commands joined by `&&`, optional `NAME=value` variables in front, `vitest run` and plain arguments (a `;` or `||` chain, `pnpm exec`, `cross-env` or quoted arguments with spaces give no command, and the check then fails loudly). Each gives the arguments that select files, as `vitest list` takes them. */
function segmentsOf(script: string): Segment[] {
  return script
    .split('&&')
    .map((part) => part.trim())
    .flatMap((part) => {
      const words = part.split(/\s+/u);
      const env: Record<string, string> = {};
      while (words[0] !== undefined && /^[A-Z_][A-Z0-9_]*=/u.test(words[0])) {
        const [name = '', ...value] = (words.shift() ?? '').split('=');
        env[name] = value.join('=');
      }
      if (words[0] !== 'vitest' || words[1] !== 'run') return [];
      return [{ args: words.slice(2).filter((word) => word !== '--passWithNoTests'), env }];
    });
}

/**
 * The problems the egress suites have in the tree at `root`, each naming the file, the case or the package:
 * a file missing, a case marked skipped or todo in the source, a recorded case the listing lacks, the package in no group or a group CI does not run, and a command of the package that does not select a file.
 * It reads files and lists cases; it runs no test, and it claims nothing about a case skipped while it runs.
 */
export function egressProblems(root: string, list: Lister = vitestListing): string[] {
  const problems: string[] = [];
  const packages = packagesOf(root);
  const target = packages.find((pkg) => pkg.name === EGRESS_PACKAGE);
  if (target === undefined) return [`${EGRESS_PACKAGE}: the package is not in the workspace`];
  const scripts = rootScripts(root);
  const running = groupsRunByCi(root);
  const groups = running.filter((group) => packagesOfGroup(scripts[`test:unit:${group}`] ?? '', packages.filter((pkg) => pkg.test !== undefined).map((pkg) => pkg.name)).includes(EGRESS_PACKAGE));
  if (groups.length === 0) problems.push(`${EGRESS_PACKAGE}: no group that the CI unit job runs selects the package (groups run: ${running.join(', ') || 'none'})`);
  if (groups.length > 1) problems.push(`${EGRESS_PACKAGE}: more than one group selects the package (${groups.join(', ')})`);

  const files = Object.keys(EXPECTED_CASES).map((file) => ({ file, path: `${EGRESS_FOLDER}/${file}` }));
  const present = files.filter(({ path }) => existsSync(join(target.dir, path)));
  for (const { path } of files.filter((file) => !present.includes(file))) problems.push(`${path}: the file is missing`);
  for (const { path } of present) {
    const lines = readFileSync(join(target.dir, path), 'utf8').split('\n');
    lines.forEach((line, index) => {
      if (markedOut(line)) problems.push(`${path}: line ${index + 1} marks a case or a group as skipped, todo, only or failing: ${NAMED.exec(line)?.[2] ?? line.trim()}`);
    });
  }

  const segments = segmentsOf(target.test ?? '');
  if (segments.length === 0) {
    problems.push(`${EGRESS_PACKAGE}: the test script runs no vitest command`);
    return problems;
  }
  const listed = segments.flatMap((segment) => list(target.dir, segment.args, segment.env));
  for (const { file, path } of present) {
    const names = new Set(listed.filter((entry) => entry.file === path).map((entry) => entry.name));
    if (names.size === 0) {
      problems.push(`${path}: no command of the package's test script lists a case of the file`);
      continue;
    }
    for (const name of EXPECTED_CASES[file] ?? []) if (!names.has(name)) problems.push(`${path}: the listing lacks the case "${name}"`);
  }
  return problems;
}
