import { readImports } from './imports.js';
import { isInside } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const TRACING_GUARD_SCAN_ROOTS: readonly string[] = ['ee'];

const PACKAGE = 'ee/assistant-agent';
const LOAD_FILE = `${PACKAGE}/src/tracing-guard-load.ts`;
const LOAD_SPECIFIER = './tracing-guard-load.js';
/** The files that run an agent or build a model call the guard again at each use, which catches a variable set after the load. */
const ENFORCING_FILES = [`${PACKAGE}/src/agent-run.ts`, `${PACKAGE}/src/chat-model.ts`];
const CALL = /\bclearTracingVariables\s*\(/u;
const TRACING_STACK = /^(?:langchain|deepagents|@langchain\/)/u;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;

const isProduction = (path: string): boolean => !TEST_FILE.test(path) && !path.split('/').includes('testing');

/**
 * The guard that keeps the assistant's tracing stack from sending traces unless the operator opts in: a file of `ee/assistant-agent` that loads `langchain`, `deepagents` or a `@langchain/*` package must import the
 * loader of the guard first, the loader must call the guard, the files that run a turn must call it at each use, and no file may load the stack by `import()` or `require` (a load that order cannot guard). Removing the
 * loader, moving its import below the stack's, or loading the stack another way fails here.
 */
export function checkTracingGuard(files: readonly SourceFile[], read: typeof readImports = readImports): Violation[] {
  const violations: Violation[] = [];
  const fail = (file: string, line: number, specifier: string, reason: string): void => void violations.push({ rule: 'tracing-guard', file, line, specifier, reason });
  const inPackage = files.filter((file) => isInside(file.path, `${PACKAGE}/src`) && isProduction(file.path));
  const load = inPackage.find((file) => file.path === LOAD_FILE);
  if (load === undefined) fail(LOAD_FILE, 1, LOAD_SPECIFIER, 'the module that clears the tracing variables before the stack is loaded is missing');
  else {
    const guardImported = read(load.path, load.text).some((ref) => ref.specifier === './tracing-guard.js');
    if (!guardImported || !CALL.test(load.text)) fail(load.path, 1, './tracing-guard.js', 'the loader must import the guard and call clearTracingVariables()');
  }
  for (const path of ENFORCING_FILES) {
    const file = inPackage.find((candidate) => candidate.path === path);
    if (file === undefined || !CALL.test(file.text)) fail(path, 1, 'clearTracingVariables', 'must call clearTracingVariables() when a turn or a model is started');
  }
  for (const file of inPackage) {
    if (file.path === LOAD_FILE) continue;
    const refs = [...read(file.path, file.text)].sort((a, b) => a.line - b.line);
    for (const ref of refs.filter((candidate) => TRACING_STACK.test(candidate.specifier) && (candidate.form === 'dynamic' || candidate.form === 'require'))) {
      fail(file.path, ref.line, ref.specifier, 'the tracing stack is loaded only by a static import that follows the guard\'s loader');
    }
    const loading = refs.filter((ref) => ref.form !== 'type' && ref.form !== 'dynamic' && ref.form !== 'require');
    const stack = loading.find((ref) => TRACING_STACK.test(ref.specifier));
    if (stack === undefined) continue;
    if (loading[0]?.specifier !== LOAD_SPECIFIER) fail(file.path, stack.line, stack.specifier, `loads the tracing stack, so its first import must be '${LOAD_SPECIFIER}', which clears the tracing variables`);
  }
  return violations;
}
