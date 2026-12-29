import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import ts from 'typescript';
import { z } from 'zod';
import { edited } from './edit.ts';
import { APPLIED, OUTSIDE, OUTSIDE_SAID, outputOfRun } from './outside.ts';
import { resultsIn } from './reported.ts';
import type { Case, Mutant } from './types.ts';

export const CONFIG = fileURLToPath(new URL('./mutation.config.ts', import.meta.url));
const OUTSIDE_REPORTER = fileURLToPath(new URL('./outside-reporter.ts', import.meta.url));

export interface Options {
  readonly repository: string;
  /** The configuration of each run; a test of the runner names another. */
  readonly config?: string;
  /** How many mutants are run at once, each in a run of its own; one by default. */
  readonly jobs?: number;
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

/** Each run holds one test worker and, for some, a database of its own, so no more than a few are worth running together, and none beside another on a small machine. */
export function jobsOf(asked: string | undefined, cores: number): number {
  if (asked === undefined) return Math.max(1, Math.min(4, Math.floor(cores / 4)));
  if (!/^[1-9]\d?$/.test(asked)) throw new Error(`jobs are asked for as a number, not ${asked}`);
  return Number(asked);
}

/** A test file's package, which the file is run from, and the file within it. */
function placeOf(file: string): { readonly root: string; readonly within: string } {
  const at = file.indexOf('/src/');
  if (at < 0) throw new Error(`${file} is not under a package's src folder`);
  return { root: file.slice(0, at), within: file.slice(at + 1) };
}

/** What is wrong with a mutant as far as its text and the files it names tell; needs no build and loads nothing. */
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
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  for (const each of mutant.cases) {
    if (!existsSync(join(repository, each.file))) {
      problems.push(`${mutant.id}: ${each.file} is not there`);
      continue;
    }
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

/** Starts one test run in a process group of its own, so that stopping it stops its workers too. */
function start(command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, options: Options): Promise<{ output: string; marked: readonly string[]; timedOut: boolean; failed: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const kept = outputOfRun();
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
    child.stdout.setEncoding('utf8').on('data', kept.stream());
    child.stderr.setEncoding('utf8').on('data', kept.stream());
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', stop);
      const { end: output, marked } = kept.closed();
      resolve({ output, marked, timedOut, failed: code !== 0 });
    });
  });
}

/** The cases by the package each is run from. */
function byRoot(cases: readonly Case[]): ReadonlyMap<string, readonly Case[]> {
  const roots = new Map<string, Case[]>();
  for (const each of cases) roots.set(placeOf(each.file).root, [...(roots.get(placeOf(each.file).root) ?? []), each]);
  return roots;
}

const filesOf = (cases: readonly Case[]) => [...new Set(cases.map((each) => placeOf(each.file).within))];
const fromRoot = (repository: string, path: string) => relative(repository, path).split(sep).join('/');

function environmentOf(repository: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NBX_MUTATION_REPOSITORY: repository };
  delete env['NBX_MUTANT'];
  return env;
}

const listSchema = z.array(z.object({ name: z.string(), file: z.string() }));
/** Every named file of a package is loaded at once, which takes longer than the cases of one mutant. */
const LIST_LIMIT_MS = 600_000;

interface Registered {
  /** By file and full name. */
  readonly tests: ReadonlySet<string>;
  /** By package, why its tests could not be listed. */
  readonly unlisted: ReadonlyMap<string, string>;
}

/**
 * The tests Vitest registers in the files of these cases: each file is loaded as a run would load it and no test or hook is run. A test that is gone, renamed, skipped or left out by `only` is not among them;
 * one that skips itself as it runs is.
 */
async function registered(cases: readonly Case[], options: Options): Promise<Registered> {
  const repository = realpathSync(options.repository);
  const tests = new Set<string>();
  const unlisted = new Map<string, string>();
  for (const [root, here] of byRoot(cases)) {
    options.signal?.throwIfAborted();
    const folder = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
    try {
      const list = join(folder, 'list.json');
      // under CI Vitest refuses a file with `.only`; the listing collects it, so that a case it leaves out is named
      const args = ['list', '--config', options.config ?? CONFIG, '--root', '.', ...filesOf(here), '--staticParse=false', '--allowOnly', `--json=${list}`];
      const ran = await start(join(repository, root, 'node_modules/.bin/vitest'), args, join(repository, root), environmentOf(repository), { ...options, timeoutMs: options.timeoutMs ?? LIST_LIMIT_MS });
      options.signal?.throwIfAborted();
      if (ran.failed || !existsSync(list)) unlisted.set(root, `${root}: its tests could not be listed\n${ran.output.slice(-2000)}`);
      else for (const each of listSchema.parse(JSON.parse(readFileSync(list, 'utf8')))) tests.add(keyOf(fromRoot(repository, each.file), each.name));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  return { tests, unlisted };
}

/** Why the cases of a mutant cannot be run as named, from what Vitest registers. */
function unregistered(mutant: Mutant, found: Registered): string[] {
  const unlisted = [...byRoot(mutant.cases).keys()].flatMap((root) => found.unlisted.get(root) ?? []);
  if (unlisted.length > 0) return unlisted;
  return mutant.cases.filter((each) => !found.tests.has(keyOf(each.file, nameOf(each)))).map((each) => `${mutant.id}: ${each.file} has no case "${each.suite} > ${each.title}"`);
}

async function run(cases: readonly Case[], mutant: Mutant | undefined, options: Options): Promise<Ran> {
  const repository = realpathSync(options.repository);
  const results = new Map<string, Result[]>();
  const broken: string[] = [];
  const applied = new Set<string>();
  let timedOut = false;
  for (const [root, here] of byRoot(cases)) {
    options.signal?.throwIfAborted();
    const folder = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
    try {
      const report = join(folder, 'report.json');
      const files = filesOf(here);
      const pattern = `^(${[...new Set(here.map((each) => literal(nameOf(each))))].join('|')})$`;
      const env = environmentOf(repository);
      if (mutant !== undefined) env['NBX_MUTANT'] = JSON.stringify({ id: mutant.id, edits: mutant.edits });
      const args = ['run', '--config', options.config ?? CONFIG, '--root', '.', ...files, '-t', pattern, '--reporter=json', `--reporter=${OUTSIDE_REPORTER}`, `--outputFile=${report}`];
      const ran = await start(join(repository, root, 'node_modules/.bin/vitest'), args, join(repository, root), env, options);
      options.signal?.throwIfAborted();
      timedOut ||= ran.timedOut;
      for (const edit of mutant?.edits ?? []) if (ran.marked.includes(`${APPLIED}${edit.file}`)) applied.add(edit.file);
      for (const line of ran.marked) if (line.startsWith(OUTSIDE)) broken.push(`${root}: failed outside its tests: ${stripVTControlCharacters(line.slice(OUTSIDE.length))}`);
      if (!existsSync(report)) {
        broken.push(`${root}: no report\n${ran.output.slice(-2000)}`);
        continue;
      }
      if (!ran.timedOut && !ran.marked.includes(OUTSIDE_SAID)) broken.push(`${root}: the run did not say what failed outside its tests`);
      const reported = resultsIn(report);
      // a run that fails unchanged proves nothing, even where every case passed: a teardown or a rejection nothing handled fails the process and no case
      if (mutant === undefined && ran.failed) broken.push(`${root}: the unchanged run failed\n${ran.output.slice(-2000)}`);
      for (const file of reported) {
        const name = fromRoot(repository, file.name);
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
const INTERNAL = /INTERNAL_ERROR|status(Code)?: 500\b|expected 500 to |answered 500\b|[[,] 500\b/;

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

/** The cases are registered and pass unchanged, then each mutant is applied alone and judged by how its cases fail. */
export async function runMutants(mutants: readonly Mutant[], options: Options): Promise<Outcome[]> {
  const log = options.log ?? (() => undefined);
  const outcomes = new Map<string, Outcome>();
  const refused = (mutant: Mutant, notes: readonly string[]) => {
    if (notes.length > 0) outcomes.set(mutant.id, { id: mutant.id, status: 'error', notes });
    return notes.length > 0;
  };
  const written = mutants.filter((mutant) => !refused(mutant, problemsOf(mutant, options.repository)));
  log('listing the tests of the named files');
  const found = await registered(written.flatMap((mutant) => mutant.cases), options);
  const sound = written.filter((mutant) => !refused(mutant, unregistered(mutant, found)));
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
    const waiting = sound.filter((mutant) => !outcomes.has(mutant.id));
    const takeInTurn = async () => {
      for (let mutant = waiting.shift(); mutant !== undefined; mutant = waiting.shift()) {
        log(`applying ${mutant.id}`);
        const started = performance.now();
        try {
          const ran = await run(mutant.cases, mutant, options);
          outcomes.set(mutant.id, judge(mutant, ran, (performance.now() - started) / 1000));
        } catch (error) {
          options.signal?.throwIfAborted();
          outcomes.set(mutant.id, { id: mutant.id, status: 'error', notes: [error instanceof Error ? error.message : String(error)] });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, options.jobs ?? 1) }, takeInTurn));
  }
  return mutants.flatMap((mutant) => outcomes.get(mutant.id) ?? []);
}
