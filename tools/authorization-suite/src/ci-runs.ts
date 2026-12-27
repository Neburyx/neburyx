import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, matchesGlob } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { z } from 'zod';

/** The job that runs the named cases again, with a check taken out: it is not the job a test belongs to. */
export const MUTATION_JOB = 'authorization';

export interface Invocation {
  readonly job: string;
  /** Where the package is, from the root of the repository. */
  readonly directory: string;
  readonly config: string;
  readonly environment: Readonly<Record<string, string>>;
  /** Parts of a path: where there are any, only files holding one of them run. */
  readonly filters: readonly string[];
  readonly excluded: readonly string[];
}

interface Package {
  readonly name: string;
  readonly directory: string;
  readonly scripts: Readonly<Record<string, string>>;
}
export interface Scripts {
  readonly root: Readonly<Record<string, string>>;
  readonly packages: readonly Package[];
}
/** The commands each CI job runs, by job, with the values of a matrix put in. */
export type Jobs = Readonly<Record<string, readonly string[]>>;

const conditional = { if: z.unknown().optional(), 'continue-on-error': z.unknown().optional() };
const stepSchema = z.looseObject({ ...conditional, run: z.string().optional() });
const jobSchema = z.looseObject({ ...conditional, strategy: z.looseObject({ matrix: z.record(z.string(), z.unknown()).optional() }).optional(), steps: z.array(stepSchema) });
const workflowSchema = z.looseObject({ jobs: z.record(z.string(), jobSchema) });
const manifestSchema = z.looseObject({ name: z.string(), scripts: z.record(z.string(), z.string()).optional() });
const patterns = z.array(z.string()).optional();
const configSchema = z.looseObject({ default: z.looseObject({ test: z.looseObject({ include: patterns, exclude: patterns }).optional() }) });

/** A job or a step that may be left out, or whose failure is let pass, proves nothing by naming a test. */
const mayNotHold = (each: { readonly if?: unknown; readonly 'continue-on-error'?: unknown }) => each.if !== undefined || (each['continue-on-error'] ?? false) !== false;

export function jobsOfWorkflow(text: string): Jobs {
  const { jobs } = workflowSchema.parse(parse(text));
  return Object.fromEntries(
    Object.entries(jobs).map(([name, job]) => {
      let commands = mayNotHold(job) ? [] : job.steps.flatMap((step) => (mayNotHold(step) ? [] : (step.run ?? [])));
      for (const [key, values] of Object.entries(job.strategy?.matrix ?? {})) {
        const place = `\${{ matrix.${key} }}`;
        if (Array.isArray(values)) commands = commands.flatMap((command) => (command.includes(place) ? values.map((value) => command.replaceAll(place, String(value))) : [command]));
      }
      return [name, commands];
    }),
  );
}

const manifest = (directory: string) => manifestSchema.parse(JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')));

export function scriptsOf(repository: string): Scripts {
  const packages = ['apps', 'services', 'ee', 'packages', 'tools'].flatMap((group) =>
    (existsSync(join(repository, group)) ? readdirSync(join(repository, group)) : [])
      .filter((name) => existsSync(join(repository, group, name, 'package.json')))
      .map((name) => {
        const { name: packageName, scripts = {} } = manifest(join(repository, group, name));
        return { name: packageName, directory: `${group}/${name}`, scripts };
      }),
  );
  return { root: manifest(repository).scripts ?? {}, packages };
}

const words = (step: string): string[] => (step.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((word) => word.replace(/^["']|["']$/g, ''));

const unknown = (what: string, command: string): never => {
  throw new Error(`cannot tell which files this runs, for ${what}: ${command}`);
};

/** The flags of `vitest run` whose effect on the files is known; with a value after them where they take one. */
const VITEST_FLAGS = /^--(config|exclude|passWithNoTests|reporter(=.+)?)$/;
const PNPM_FLAGS = /^(-r|--recursive|--if-present|--fail-if-no-match|--filter|--workspace-concurrency=\d+)$/;

const ASSIGNMENT = /^[A-Za-z_]\w*=[\w./:-]*$/;
/** What may stand beside a run: another program, which cannot leave the shell before the run starts. */
const PROGRAMS = new Set(['vitest', 'pnpm', 'node']);
const programOf = (all: readonly string[]) => all.findIndex((word) => !ASSIGNMENT.test(word));

const PIECE = /(&&)|(\n)|([ \t\r]+)|"([^"$`\\]*)"|'([^']*)'|([^\s"'$`\\;&|<>(){}]+)/y;

/**
 * The words of each step of a text that is nothing but programs and their words joined by `&&`, or by new lines where they are allowed; nothing for any other syntax of the shell, a comment included. A text that
 * holds both `&&` and a new line is other syntax too: a shell goes on to the next line past a chain that failed, so what the chain skipped would pass.
 */
function plainSteps(text: string, lines: boolean): string[][] | undefined {
  const steps: string[][] = [[]];
  const joins = new Set<'and' | 'line'>();
  let word: string | undefined;
  const end = () => {
    if (word !== undefined) steps.at(-1)?.push(word);
    word = undefined;
  };
  const trimmed = text.trim();
  PIECE.lastIndex = 0;
  while (PIECE.lastIndex < trimmed.length) {
    const piece = PIECE.exec(trimmed);
    if (piece === null) return undefined;
    const [, and, line, space, double, single, bare] = piece;
    if (line !== undefined && !lines) return undefined;
    if (and !== undefined) joins.add('and');
    if (line !== undefined) joins.add('line');
    if (joins.size > 1) return undefined;
    if (word === undefined && bare?.startsWith('#') === true) return undefined;
    if (and !== undefined || line !== undefined || space !== undefined) {
      end();
      if (space === undefined) steps.push([]);
    } else word = (word ?? '') + (double ?? single ?? bare ?? '');
  }
  end();
  const written = steps.filter((step) => step.length > 0);
  return written.every((step) => PROGRAMS.has(step[programOf(step)] ?? '')) ? written : undefined;
}

/** The `vitest run`s of a package script, with the words the command adds after its name. */
function runsOfScript(script: string, added: readonly string[]): Omit<Invocation, 'job' | 'directory'>[] {
  if (!/\bvitest["']?[ \t]+["']?run\b/.test(script)) return [];
  const steps = plainSteps(script, false) ?? unknown('syntax of the shell', script);
  return steps.flatMap((all, place) => {
    const at = programOf(all);
    if (all[at] !== 'vitest' || all[at + 1] !== 'run') {
      if (all.includes('vitest')) unknown('a runner that another command starts', script);
      return [];
    }
    const environment = Object.fromEntries(all.slice(0, at).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
    // pnpm adds what follows the name of a script to the end of the script
    const rest = [...all.slice(at + 2), ...(place === steps.length - 1 ? added : [])];
    for (const word of rest) if (word.startsWith('-') && !VITEST_FLAGS.test(word)) unknown(`the flag ${word}`, script);
    if (rest.some((word) => word.includes('${{'))) unknown('a value of the workflow', rest.join(' '));
    const valueOf = (flag: string) => rest.filter((_word, index) => rest[index - 1] === flag);
    const taken = new Set([...valueOf('--config'), ...valueOf('--exclude')]);
    return [{ config: valueOf('--config')[0] ?? 'vitest.config.ts', environment, excluded: valueOf('--exclude'), filters: rest.filter((word) => !word.startsWith('-') && !taken.has(word)) }];
  });
}

/** A step of a workflow may hold lines, as its shell leaves at the first that fails; a script of a package is run by a shell that does not. */
function runsOfCommand(command: string, scripts: Scripts, added: readonly string[] = [], lines = true): Omit<Invocation, 'job'>[] {
  const plain = plainSteps(command, lines);
  // a command of other syntax is still read roughly, to tell whether there is a run in it to refuse
  const steps = plain ?? command.split(/&&|\n/).map(words).filter((step) => step.length > 0);
  const found = steps.flatMap((all, place) => {
    const step = all.join(' ');
    if (all[0] !== 'pnpm') return [];
    let at = 1;
    const filters: string[] = [];
    let everywhere = false;
    while (all[at]?.startsWith('-') === true) {
      const flag = all[at] ?? '';
      if (!PNPM_FLAGS.test(flag)) unknown(`the flag ${flag}`, step);
      if (flag === '--filter') filters.push(all[(at += 1)] ?? '');
      everywhere ||= flag === '-r' || flag === '--recursive';
      at += 1;
    }
    if (all[at] === 'run') at += 1;
    // an operator written against the name is still found below, once it is known what the script runs
    const script = (all[at] ?? '').replace(/;$/, '');
    // flags of pnpm may also follow the name of a script of the root, as `--if-present` does
    const after = [...all.slice(at + 1), ...(place === steps.length - 1 ? added : [])];
    // with no filter and not run in every package, it is a script of the root
    if (filters.length === 0 && !everywhere) return runsOfCommand(scripts.root[script] ?? '', scripts, after, false);
    // a filter with dots selects by dependency, which this does not work out: a build may, a test run may not
    if (filters.some((filter) => filter.includes('...')) && scripts.packages.some((each) => each.scripts[script]?.includes('vitest run') === true)) unknown('a filter by dependency', step);
    const named = (filter: string) => filter.replace(/\^?\.\.\.$/, '');
    const wanted = filters.filter((filter) => !filter.startsWith('!')).map(named);
    const unwanted = filters.filter((filter) => filter.startsWith('!')).map((filter) => named(filter.slice(1)));
    return scripts.packages
      .filter(({ name }) => (wanted.length === 0 || wanted.includes(name)) && !unwanted.includes(name))
      .flatMap((each) => runsOfScript(each.scripts[script] ?? '', after).map((run) => ({ ...run, directory: each.directory })));
  });
  // in a shell that chooses, repeats, leaves or comments, a command that is read may not be run
  if (found.length > 0 && plain === undefined) unknown('syntax of the shell', command);
  return found;
}

export const invocationsOf = (jobs: Jobs, scripts: Scripts): readonly Invocation[] =>
  Object.entries(jobs).flatMap(([job, commands]) => (job === MUTATION_JOB ? [] : commands.flatMap((command) => runsOfCommand(command, scripts).map((run) => ({ ...run, job })))));

interface TestOptions {
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
}
export type ConfigOf = (path: string) => TestOptions | undefined;

/** What each config that a run names says of the files it takes; a config that is not there takes what Vitest takes by itself. */
async function configsOf(invocations: readonly Invocation[], repository: string): Promise<ConfigOf> {
  const read = new Map<string, TestOptions>();
  for (const path of new Set(invocations.map((each) => `${each.directory}/${each.config}`))) {
    const file = join(repository, path);
    if (existsSync(file)) read.set(path, configSchema.parse(await import(pathToFileURL(file).href)).default.test ?? {});
  }
  return (path) => read.get(path);
}

const INCLUDED_BY_ITSELF = ['**/*.{test,spec}.?(c|m)[jt]s?(x)'];
const EXCLUDED_BY_ITSELF = ['**/node_modules/**', '**/.git/**'];

export function runsFile(invocation: Invocation, file: string, configOf: ConfigOf): boolean {
  if (!file.startsWith(`${invocation.directory}/`)) return false;
  const inside = file.slice(invocation.directory.length + 1);
  const options = configOf(`${invocation.directory}/${invocation.config}`);
  const takes = (globs: readonly string[]) => globs.some((glob) => matchesGlob(inside, glob));
  return takes(options?.include ?? INCLUDED_BY_ITSELF) && !takes(options?.exclude ?? EXCLUDED_BY_ITSELF) && !takes(invocation.excluded) && (invocation.filters.length === 0 || invocation.filters.some((filter) => inside.includes(filter)));
}

export const jobsRunning = (file: string, invocations: readonly Invocation[], configOf: ConfigOf): string[] => [...new Set(invocations.filter((each) => runsFile(each, file, configOf)).map((each) => each.job))];

/** A package with no config file is run as its CI job runs it, with none named: naming a file that is not there fails. */
export const vitestArguments = (repository: string, directory: string, config: string, files: readonly string[]): string[] => ['run', ...(existsSync(join(repository, directory, config)) ? ['--config', config] : []), ...files];

export async function ciRunsOf(repository: string) {
  const invocations = invocationsOf(jobsOfWorkflow(readFileSync(join(repository, '.github/workflows/ci.yml'), 'utf8')), scriptsOf(repository));
  return { invocations, configOf: await configsOf(invocations, repository) };
}
