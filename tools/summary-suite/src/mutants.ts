import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { z } from 'zod';

export interface Mutation {
  readonly name: string;
  /** The text of the product's source that is taken out, and what stands in its place. */
  readonly from: string;
  readonly to: string;
}

const LIBRARY = '@neburyx-kit/grounded-answers';
/** The folder the installed library is read from: its real place, where its dependencies stand beside it. */
function installedLibrary(): string {
  return realpathSync(resolve(import.meta.dirname, '../node_modules', LIBRARY));
}

/** How many places of a text start with a part, overlapping places included. */
function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = part === '' ? -1 : text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) count += 1;
  return count;
}

/**
 * A copy of the installed library, in a folder of its own with its dependencies beside it, so that the changed file is read and nothing of the install is written. Every folder next to the library in the install (its dependencies and
 * the scope it is in) is linked into the copy's `node_modules`; the library's own folder is copied.
 */
function copyOfLibrary(directory: string): string {
  const library = installedLibrary();
  const modules = dirname(dirname(library));
  const target = join(directory, 'node_modules');
  mkdirSync(join(target, '@neburyx-kit'), { recursive: true });
  for (const entry of readdirSync(modules)) {
    const from = join(modules, entry);
    if (entry.startsWith('@')) {
      mkdirSync(join(target, entry), { recursive: true });
      for (const inner of readdirSync(from)) {
        const place = join(target, entry, inner);
        if (`${entry}/${inner}` === LIBRARY) cpSync(realpathSync(join(from, inner)), place, { recursive: true });
        else symlinkSync(realpathSync(join(from, inner)), place);
      }
    } else symlinkSync(realpathSync(from), join(target, entry));
  }
  return join(target, LIBRARY);
}

/** The modules of the installed library (its built `.js` files) that hold a text, with how many times each holds it. */
function holdersOf(library: string, text: string): readonly { readonly file: string; readonly times: number }[] {
  return readdirSync(join(library, 'dist'))
    .filter((file) => file.endsWith('.js'))
    .map((file) => ({ file, times: occurrences(readFileSync(join(library, 'dist', file), 'utf8'), text) }))
    .filter((holder) => holder.times > 0);
}

/**
 * The installed check library with one of its tests taken out: the module the changed copy makes. The text of the mutation must be in exactly one module of the pinned library, once; the install itself is never written to, since
 * the change is made in a copy that is removed again.
 */
export async function mutatedChecks(mutation: Mutation): Promise<Record<string, unknown>> {
  const holders = holdersOf(installedLibrary(), mutation.from);
  const [only] = holders;
  if (holders.length === 0) throw new Error(`the check library holds the text of the mutation ${mutation.name} in no module: update the mutation`);
  if (holders.length > 1 || only === undefined || only.times > 1) throw new Error(`the check library holds the text of the mutation ${mutation.name} more than once (${holders.map((holder) => `${holder.file} ${holder.times} times`).join(', ')}): make the text one site`);
  const directory = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
  try {
    const library = copyOfLibrary(directory);
    const file = join(library, 'dist', only.file);
    writeFileSync(file, readFileSync(file, 'utf8').replace(mutation.from, () => mutation.to));
    return z.record(z.string(), z.unknown()).parse(await import(pathToFileURL(join(library, 'dist', 'index.js')).href));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The mutation that puts the text back as it was: the control that runs through the same copy and site validation. */
export const controlOf = (mutation: Mutation): Mutation => ({ ...mutation, to: mutation.from });

/** The same copy with nothing changed: the control that shows a failure of a changed copy is the change's. */
export async function unchangedChecks(): Promise<Record<string, unknown>> {
  const directory = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
  try {
    return z.record(z.string(), z.unknown()).parse(await import(pathToFileURL(join(copyOfLibrary(directory), 'dist', 'index.js')).href));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const CASE_SUMMARY = resolve(import.meta.dirname, '../../../ee/ask/src/case-summary');

/**
 * Another module of the case summary with one piece of its source taken out. Its relative imports are rewritten to the product's own sources, which the runtime reads as they are (types stripped).
 */
export async function mutatedModule(file: string, mutation: Mutation): Promise<Record<string, unknown>> {
  const source = readFileSync(join(CASE_SUMMARY, file), 'utf8');
  if (!source.includes(mutation.from)) throw new Error(`the product's ${file} no longer holds the text of the mutation ${mutation.name}: update the mutation`);
  const mutated = source.replace(mutation.from, mutation.to).replace(/from '(\.{1,2}\/[a-z/-]+)\.js'/gu, (_whole, name: string) => `from '${pathToFileURL(resolve(CASE_SUMMARY, `${name}.ts`)).href}'`);
  const { outputText } = ts.transpileModule(mutated, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const directory = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
  try {
    const target = join(directory, 'module.mjs');
    writeFileSync(target, outputText);
    return z.record(z.string(), z.unknown()).parse(await import(pathToFileURL(target).href));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * The export's renderer over a copy of the judgement of a draft (`rejudge.ts`) with one piece of its source taken out: the copy of the renderer imports the changed judgement and the product's own sources for everything else.
 */
export async function mutatedRenderer(mutation: Mutation): Promise<Record<string, unknown>> {
  const judged = readFileSync(join(CASE_SUMMARY, 'rejudge.ts'), 'utf8');
  if (!judged.includes(mutation.from)) throw new Error(`the product's rejudge.ts no longer holds the text of the mutation ${mutation.name}: update the mutation`);
  const rewritten = (text: string, own: Readonly<Record<string, string>> = {}): string => text.replace(/from '(\.{1,2}\/[a-z/-]+)\.js'/gu, (_whole, name: string) => `from '${own[name] ?? pathToFileURL(resolve(CASE_SUMMARY, `${name}.ts`)).href}'`);
  const transpile = (text: string): string => ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const directory = mkdtempSync(join(tmpdir(), 'nbx-mutant-'));
  try {
    const rejudge = join(directory, 'rejudge.mjs');
    writeFileSync(rejudge, transpile(rewritten(judged.replace(mutation.from, mutation.to))));
    const render = join(directory, 'export-render.mjs');
    writeFileSync(render, transpile(rewritten(readFileSync(join(CASE_SUMMARY, 'export-render.ts'), 'utf8'), { './rejudge': pathToFileURL(rejudge).href })));
    return z.record(z.string(), z.unknown()).parse(await import(pathToFileURL(render).href));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
