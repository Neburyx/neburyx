import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import ts from 'typescript';
import { edited } from './edit.ts';
import { OUTSIDE } from './outside.ts';
import type { Case, Mutant } from './types.ts';

export const CONFIG = fileURLToPath(new URL('./mutation.config.ts', import.meta.url));
const OUTSIDE_REPORTER = fileURLToPath(new URL('./outside-reporter.ts', import.meta.url));

export interface Options {
  readonly repository: string;
  /** The configuration of each run; a test of the runner names another. */
  readonly config?: string;
  /** How long one run of the cases of a mutant may take. */
  readonly timeoutMs?: number;
  /** Aborting it stops the run under way. */
  readonly signal?: AbortSignal;
  readonly log?: (line: string) => void;
}

/** `caught`: every case failed as recorded. `survived`: a case still passes. `error`: the run says nothing about the check. */
export interface Outcome {
  readonly id: string;
  readonly status: 'caught' | 'survived' | 'error';
  readonly seconds?: number;
  readonly notes: readonly string[];
}

/** The mutants and, of each, the cases a run was asked for: every one, or those named by their id or by the path of a case. */
export function select(mutants: readonly Mutant[], selectors: readonly string[]): Mutant[] {
  const ids = new Set(mutants.map((mutant) => mutant.id));
  if (ids.size !== mutants.length) throw new Error('two mutants have the same id');
  const paths = new Set(mutants.flatMap((mutant) => mutant.cases.map((each) => each.path)));
  const unknown = selectors.filter((selector) => !ids.has(selector) && !paths.has(selector));
  if (unknown.length > 0) throw new Error(`no mutant and no path is called ${unknown.join(', ')}; the paths are ${[...paths].join(', ')}`);
  if (selectors.length === 0) return [...mutants];
  return mutants.flatMap((mutant) => {
    const cases = selectors.includes(mutant.id) ? mutant.cases : mutant.cases.filter((each) => selectors.includes(each.path));
    return cases.length === 0 ? [] : [{ ...mutant, cases }];
  });
}

/**
 * The mutants of one share of a run split into several, asked for as `2/3`. They are dealt in turn, so each mutant is in exactly one share whatever is added, and the shares take about
 * as long as each other.
 */
export function shardOf(mutants: readonly Mutant[], shard: string): Mutant[] {
  const [, at, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shard) ?? [];
  if (at === undefined || of === undefined || Number(at) > Number(of)) throw new Error(`a shard is asked for as 2/3, not ${shard}`);
  return mutants.filter((_, index) => index % Number(of) === Number(at) - 1);
}

/** A test file's package, which the file is run from, and the file within it. */
function placeOf(file: string): { readonly root: string; readonly within: string } {
  const at = file.indexOf('/src/');
  if (at < 0) throw new Error(`${file} is not under a package's src folder`);
  return { root: file.slice(0, at), within: file.slice(at + 1) };
}

const quoted = (text: string, wanted: string) => ["'", '"', '`'].some((quote) => text.includes(`${quote}${wanted}${quote}`));

/** What is wrong with a mutant before anything is run; needs no build. */
export function problemsOf(mutant: Mutant, repository: string): string[] {
  const problems: string[] = [];
  if (mutant.edits.length === 0) problems.push(`${mutant.id} changes nothing`);
  if (mutant.cases.length === 0) problems.push(`${mutant.id} names no case`);
  for (const file of new Set(mutant.edits.map((edit) => edit.file))) {
    const path = join(repository, file);
    if (!existsSync(path)) {
      problems.push(`${mutant.id}: ${file} is not there`);
      continue;
    }
    try {
      const changed = edited(readFileSync(path, 'utf8'), mutant.edits.filter((edit) => edit.file === file), mutant.id);
      const { diagnostics } = ts.transpileModule(changed, { fileName: path, reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } });
      if (diagnostics !== undefined && diagnostics.length > 0) problems.push(`${mutant.id}: ${file} no longer parses once changed`);
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  for (const each of mutant.cases) {
    const path = join(repository, each.file);
    if (!existsSync(path)) {
      problems.push(`${mutant.id}: ${each.file} is not there`);
      continue;
    }
    const text = readFileSync(path, 'utf8');
    const title = each.declared ?? each.title;
    if (!each.suite.split(' > ').every((part) => quoted(text, part)) || !quoted(text, title) || (each.row !== undefined && !text.includes(each.row))) problems.push(`${mutant.id}: ${each.file} has no case "${each.suite} > ${each.title}"`);
    // a failure that says little more than that an assertion failed would be met by any of them
    if (each.failure.replace(/^AssertionError:?\s*/, '').length < 12) problems.push(`${mutant.id}: the failure recorded for "${each.title}" says too little to tell it from another`);
  }
  return problems;
}

interface Result {
  readonly status: string;
  readonly failures: readonly string[];
}

interface Ran {
  /** By file and full name; a name two tests have is listed with both. */
  readonly results: ReadonlyMap<string, readonly Result[]>;
  /** Files that did not load, runs that gave no report, and errors outside every test. */
  readonly broken: readonly string[];
  readonly applied: ReadonlySet<string>;
  readonly timedOut: boolean;
}

const keyOf = (file: string, name: string) => `${file} ${name}`;
const nameOf = (each: Case) => `${each.suite} > ${each.title}`;
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Report {
  readonly testResults: readonly {
    readonly name: string;
    readonly status: string;
    readonly message?: string;
    readonly assertionResults: readonly { readonly ancestorTitles: readonly string[]; readonly title: string; readonly status: string; readonly failureMessages?: readonly string[] | null }[];
  }[];
}

/** Starts one test run in a process group of its own, so that stopping it stops its workers too. */
function start(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, options: Options): Promise<{ output: string; timedOut: boolean; failed: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let timedOut = false;
    const stop = () => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs ?? 180_000);
    options.signal?.addEventListener('abort', stop, { once: true });
    const keep = (chunk: Buffer) => (output = (output + chunk.toString()).slice(-200_000));
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', stop);
      resolve({ output, timedOut, failed: code !== 0 });
    });
  });
}

/** Runs the named cases and no others, package by package. */
async function run(cases: readonly Case[], mutant: Mutant | undefined, options: Options): Promise<Ran> {
  const repository = realpathSync(options.repository);
  const results = new Map<string, Result[]>();
  const broken: string[] = [];
  const applied = new Set<string>();
  let timedOut = false;
  const roots = new Map<string, Case[]>();
  for (const each of cases) roots.set(placeOf(each.file).root, [...(roots.get(placeOf(each.file).root) ?? []), each]);
  for (const [root, here] of roots) {
    options.signal?.throwIfAborted();
    const folder = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
    try {
      const report = join(folder, 'report.json');
      const files = [...new Set(here.map((each) => placeOf(each.file).within))];
      const pattern = `^(${[...new Set(here.map((each) => literal(nameOf(each))))].join('|')})$`;
      const env: NodeJS.ProcessEnv = { ...process.env, NBX_MUTATION_REPOSITORY: repository };
      delete env['NBX_MUTANT'];
      if (mutant !== undefined) env['NBX_MUTANT'] = JSON.stringify({ id: mutant.id, edits: mutant.edits });
      const args = ['run', '--config', options.config ?? CONFIG, '--root', '.', ...files, '-t', pattern, '--reporter=json', `--reporter=${OUTSIDE_REPORTER}`, `--outputFile=${report}`];
      const ran = await start(join(repository, root, 'node_modules/.bin/vitest'), args, join(repository, root), env, options);
      options.signal?.throwIfAborted();
      timedOut ||= ran.timedOut;
      for (const edit of mutant?.edits ?? []) if (ran.output.includes(`[mutant-applied] ${edit.file}\n`)) applied.add(edit.file);
      for (const line of ran.output.split('\n')) if (line.startsWith(OUTSIDE)) broken.push(`${root}: failed outside its tests: ${stripVTControlCharacters(line.slice(OUTSIDE.length))}`);
      if (!existsSync(report)) {
        broken.push(`${root}: no report\n${ran.output.slice(-2000)}`);
        continue;
      }
      const reported = (JSON.parse(readFileSync(report, 'utf8')) as Report).testResults;
      // a run that fails unchanged proves nothing, even where every case passed: a teardown or a rejection nothing handled fails the process and no case
      if (mutant === undefined && ran.failed) broken.push(`${root}: the unchanged run failed\n${ran.output.slice(-2000)}`);
      for (const file of reported) {
        const name = relative(repository, file.name).split(sep).join('/');
        if (file.status === 'failed' && file.assertionResults.length === 0) broken.push(`${name} did not load: ${stripVTControlCharacters(file.message ?? '').split('\n')[0] ?? ''}`);
        for (const test of file.assertionResults) {
          const key = keyOf(name, [...test.ancestorTitles, test.title].join(' > '));
          results.set(key, [...(results.get(key) ?? []), { status: test.status, failures: (test.failureMessages ?? []).map((each) => stripVTControlCharacters(each)) }]);
        }
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  return { results, broken, applied, timedOut };
}

/** How an answer that is an internal error reads in the message of an assertion. */
const INTERNAL = /INTERNAL_ERROR|status(Code)?: 500\b|expected 500 to |[[,] 500\b/;

/** What one case says about the mutant it ran under. */
function verdict(each: Case, mutant: Mutant, ran: Ran): { readonly status: Outcome['status']; readonly note?: string } {
  const found = ran.results.get(keyOf(each.file, nameOf(each))) ?? [];
  const about = `${each.path}: "${each.title}"`;
  const [result] = found;
  if (result === undefined) return { status: 'error', note: `${about} did not run` };
  if (found.length > 1) return { status: 'error', note: `${about} is the name of ${found.length} tests` };
  if (result.status === 'passed') return { status: 'survived', note: `${about} still passes` };
  if (result.status !== 'failed') return { status: 'error', note: `${about} did not run (${result.status})` };
  // each message without its stack, whose line numbers are not answers; a second one, of a teardown say, is judged as the first
  const messages = result.failures.map((each) => each.split(/\n\s+at /)[0] ?? '');
  const shown = (message: string) => (message.split('\n')[0] ?? '').slice(0, 300);
  const other = messages.find((message) => !message.startsWith('AssertionError') || !message.includes(each.failure));
  if (messages.length === 0 || other !== undefined) return { status: 'error', note: `${about} failed another way: ${shown(other ?? '')}` };
  const internal = mutant.backstop === true ? undefined : messages.find((message) => INTERNAL.test(message));
  if (internal !== undefined) return { status: 'error', note: `${about} was answered by an internal error: ${shown(internal)}` };
  return { status: 'caught' };
}

function judge(mutant: Mutant, ran: Ran, seconds: number): Outcome {
  const unapplied = [...new Set(mutant.edits.map((edit) => edit.file))].filter((file) => !ran.applied.has(file));
  const faults = [
    ...(ran.timedOut ? ['the run timed out'] : []),
    ...ran.broken,
    ...unapplied.map((file) => `the change to ${file} was not applied: no case loads it, or its text is not there once`),
  ];
  if (faults.length > 0) return { id: mutant.id, status: 'error', seconds, notes: faults };
  const verdicts = mutant.cases.map((each) => verdict(each, mutant, ran));
  const status = verdicts.some((each) => each.status === 'error') ? 'error' : verdicts.some((each) => each.status === 'survived') ? 'survived' : 'caught';
  return { id: mutant.id, status, seconds, notes: verdicts.flatMap((each) => each.note ?? []) };
}

/** The cases pass unchanged, then each mutant is applied alone and judged by how its cases fail. */
export async function runMutants(mutants: readonly Mutant[], options: Options): Promise<Outcome[]> {
  const log = options.log ?? (() => undefined);
  const outcomes = new Map<string, Outcome>();
  const sound = mutants.filter((mutant) => {
    const problems = problemsOf(mutant, options.repository);
    if (problems.length > 0) outcomes.set(mutant.id, { id: mutant.id, status: 'error', notes: problems });
    return problems.length === 0;
  });
  if (sound.length > 0) {
    const all = new Map(sound.flatMap((mutant) => mutant.cases).map((each) => [keyOf(each.file, nameOf(each)), each]));
    log(`running the ${all.size} named cases unchanged`);
    const unchanged = await run([...all.values()], undefined, options);
    for (const mutant of sound) {
      const failing = mutant.cases.filter((each) => {
        const found = unchanged.results.get(keyOf(each.file, nameOf(each)));
        return found === undefined || found.length !== 1 || found[0]?.status !== 'passed';
      });
      if (failing.length === 0 && !unchanged.timedOut && unchanged.broken.length === 0) continue;
      const notes = [...(unchanged.timedOut ? ['the unchanged run timed out'] : []), ...unchanged.broken, ...failing.map((each) => `${each.path}: "${each.title}" does not pass unchanged`)];
      outcomes.set(mutant.id, { id: mutant.id, status: 'error', notes });
    }
    for (const mutant of sound) {
      if (outcomes.has(mutant.id)) continue;
      log(`applying ${mutant.id}`);
      const started = performance.now();
      const ran = await run(mutant.cases, mutant, options);
      outcomes.set(mutant.id, judge(mutant, ran, (performance.now() - started) / 1000));
    }
  }
  return mutants.flatMap((mutant) => outcomes.get(mutant.id) ?? []);
}
