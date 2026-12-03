import ts from 'typescript';
import { scriptKindOf } from './imports.js';
import { isFileModule, isInside, resolveRelative } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const TRACING_GUARD_SCAN_ROOTS: readonly string[] = ['ee', 'services', 'packages'];

const PACKAGE = 'ee/assistant-agent/src';
const LOADER = `${PACKAGE}/tracing-guard-load`;
const GUARD = `${PACKAGE}/tracing-guard`;
const GUARD_CALL = 'clearTracingVariables';
const TURN_FILES = [`${PACKAGE}/agent-run.ts`, `${PACKAGE}/chat-model.ts`];
const STACK = /^(?:(?:langchain|deepagents|langsmith)(?:\/|$)|@langchain\/)/u;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;

const isProduction = (path: string): boolean => !TEST_FILE.test(path) && !path.split('/').includes('testing') && !path.endsWith('.d.ts');
const isStack = (specifier: string): boolean => STACK.test(specifier);

interface Load {
  readonly specifier: string;
  readonly line: number;
  /** A static import or re-export, which runs in the order written; a dynamic load, or a computed one (specifier undefined), runs when it is reached. */
  readonly kind: 'static' | 'dynamic' | 'computed';
}

const literal = (node: ts.Node | undefined): string | undefined => (node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined);

/** A call that loads a module: `import()`, `require()`, or a call of a function made by `createRequire`, whether the call is written on it or through a name it was assigned to. */
function isLoaderCall(callee: ts.Expression, requires: ReadonlySet<string>): boolean {
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(callee)) return callee.text === 'require' || requires.has(callee.text);
  return ts.isCallExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'createRequire';
}

/** The names a `createRequire` call is assigned to. */
function requireNames(file: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined && ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === 'createRequire') names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** What a file loads at run time: type-only imports and re-exports load nothing. */
function loadsOf(file: ts.SourceFile): Load[] {
  const loads: Load[] = [];
  const requires = requireNames(file);
  const at = (node: ts.Node): number => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly !== true) loads.push({ specifier: literal(node.moduleSpecifier) ?? '', line: at(node), kind: 'static' });
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined && !node.isTypeOnly) loads.push({ specifier: literal(node.moduleSpecifier) ?? '', line: at(node), kind: 'static' });
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) loads.push({ specifier: literal(node.moduleReference.expression) ?? '', line: at(node), kind: 'static' });
    else if (ts.isCallExpression(node) && isLoaderCall(node.expression, requires)) {
      const specifier = literal(node.arguments[0]);
      loads.push({ specifier: specifier ?? '', line: at(node), kind: specifier === undefined ? 'computed' : 'dynamic' });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return loads;
}

/** The identifiers a file imports from the guard module, by local name. */
function guardBindings(file: ts.SourceFile, path: string): Set<string> {
  const names = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly === true) continue;
    const resolved = resolveRelative(path, literal(statement.moduleSpecifier) ?? '');
    const bindings = statement.importClause?.namedBindings;
    if (resolved === undefined || !isFileModule(resolved, GUARD) || bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) if (!element.isTypeOnly && (element.propertyName ?? element.name).text === element.name.text) names.add(element.name.text);
  }
  return names;
}

const callsOf = (file: ts.SourceFile, names: ReadonlySet<string>, wanted: string, topLevelOnly: boolean): boolean => {
  if (!names.has(wanted)) return false;
  const isCall = (node: ts.Node): boolean => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === wanted;
  if (topLevelOnly) return file.statements.some((statement) => ts.isExpressionStatement(statement) && isCall(statement.expression));
  let found = false;
  const visit = (node: ts.Node): void => {
    if (isCall(node)) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

/**
 * What keeps the assistant from sending traces: the files of `ee/assistant-agent` that load the LangChain stack (or `langsmith`) begin with the import of the loader, the loader runs the guard first and loads nothing else,
 * the files that start a turn or a model call the guard again, and nothing outside that package, and no `import()` or `require` anywhere, loads the stack.
 */
export function checkTracingGuard(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  const fail = (file: string, line: number, specifier: string, reason: string): void => void violations.push({ rule: 'tracing-guard', file, line, specifier, reason });
  const production = files.filter((file) => isProduction(file.path));
  const parsed = new Map(production.map((file) => [file.path, ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path))]));
  const isLoader = (path: string, specifier: string): boolean => {
    const resolved = resolveRelative(path, specifier);
    return resolved !== undefined && isFileModule(resolved, LOADER);
  };

  const loader = production.find((file) => file.path.replace(/\.[cm]?[jt]sx?$/u, '') === LOADER);
  const loaderAst = loader === undefined ? undefined : parsed.get(loader.path);
  if (loader === undefined || loaderAst === undefined) fail(`${LOADER}.ts`, 1, GUARD_CALL, 'the module that clears the tracing variables before the stack is loaded is missing');
  else {
    if (!callsOf(loaderAst, guardBindings(loaderAst, loader.path), GUARD_CALL, true)) fail(loader.path, 1, GUARD_CALL, `the loader must import ${GUARD_CALL} from the guard and call it at the top of the module`);
    for (const load of loadsOf(loaderAst)) {
      const resolved = resolveRelative(loader.path, load.specifier);
      if (resolved === undefined || !isFileModule(resolved, GUARD)) fail(loader.path, load.line, load.specifier, 'the loader loads only the guard, so that nothing of the stack runs before it');
    }
  }

  for (const file of production) {
    const ast = parsed.get(file.path);
    if (ast === undefined || file === loader) continue;
    const loads = loadsOf(ast);
    const inPackage = isInside(file.path, PACKAGE);
    for (const load of loads) {
      if (load.kind === 'computed' && inPackage) fail(file.path, load.line, '(computed)', 'a load whose module is computed cannot be checked, so the package makes none');
      if (!isStack(load.specifier)) continue;
      if (!inPackage) fail(file.path, load.line, load.specifier, 'only the assistant agent package loads the tracing stack, behind its guard');
      else if (load.kind === 'dynamic') fail(file.path, load.line, load.specifier, 'the tracing stack is loaded only by a static import that follows the loader');
    }
    if (!inPackage) continue;
    const staticLoads = loads.filter((load) => load.kind === 'static');
    const stack = staticLoads.find((load) => isStack(load.specifier));
    if (stack !== undefined && !(staticLoads[0] !== undefined && isLoader(file.path, staticLoads[0].specifier))) {
      fail(file.path, stack.line, stack.specifier, 'loads the tracing stack, so its first import must be the loader of the guard, which clears the tracing variables');
    }
    if (TURN_FILES.includes(file.path) && !callsOf(ast, guardBindings(ast, file.path), GUARD_CALL, false)) fail(file.path, 1, GUARD_CALL, `must import ${GUARD_CALL} from the guard and call it when a turn or a model is started`);
  }
  for (const path of TURN_FILES) if (!production.some((file) => file.path === path)) fail(path, 1, GUARD_CALL, 'the file that starts a turn or a model is missing, so the check cannot hold');
  return violations;
}
