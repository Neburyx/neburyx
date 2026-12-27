import ts from 'typescript';

function rootOf(callee: ts.Expression): string | undefined {
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee)) return rootOf(ts.isTaggedTemplateExpression(callee) ? callee.tag : callee.expression);
  return undefined;
}

const LEFT_OUT: ReadonlySet<string> = new Set(['skip', 'skipIf', 'runIf', 'todo']);

function leftOut(callee: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(callee)) return LEFT_OUT.has(callee.name.text) || leftOut(callee.expression);
  if (ts.isCallExpression(callee)) return leftOut(callee.expression);
  return ts.isTaggedTemplateExpression(callee) && leftOut(callee.tag);
}

const titleOf = (call: ts.CallExpression): string | undefined => {
  const [first] = call.arguments;
  return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
};

const RELATIVE = /^\.\.?\//;
/** The options of a test that leave it run. */
const HARMLESS = new Set(['timeout', 'retry', 'repeats', 'concurrent', 'sequential', 'shuffle']);

/** The text of a module a file imports by a relative path, or nothing where there is none. */
export type Load = (from: string, specifier: string) => { readonly path: string; readonly source: string } | undefined;

const parsed = (path: string, source: string): ts.SourceFile => ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);

/** What a name stands for where it is written: a value or a function of an enclosing block, or of a module imported by a relative path. */
function valueOf(name: { readonly text: string; readonly parent: ts.Node }, load: Load): ts.Node | undefined {
  for (let scope: ts.Node = name.parent; ; scope = scope.parent) {
    if (ts.isFunctionLike(scope) && scope.parameters.some((each) => each.name.getText() === name.text)) return undefined;
    if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
      for (const statement of scope.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name?.text === name.text) return statement;
        if (!ts.isVariableStatement(statement)) continue;
        const found = statement.declarationList.declarations.find((each) => ts.isIdentifier(each.name) && each.name.text === name.text);
        if (found !== undefined) return found.initializer;
      }
    }
    if (ts.isSourceFile(scope)) return importedValue(scope, name.text, load);
  }
}

function importedValue(file: ts.SourceFile, name: string, load: Load): ts.Node | undefined {
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier) || !RELATIVE.test(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    const found = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements.find((each) => each.name.text === name) : undefined;
    if (found === undefined) continue;
    const module = load(file.fileName, statement.moduleSpecifier.text);
    if (module === undefined) return undefined;
    const source = parsed(module.path, module.source);
    const end = source.statements.at(-1);
    return end === undefined ? undefined : valueOf({ text: (found.propertyName ?? found.name).text, parent: end }, load);
  }
  return undefined;
}

const unwrapped = (node: ts.Node): ts.Node =>
  ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ? unwrapped(node.expression) : node;

/** What a function gives, where it is nothing but one expression. */
function givenBy(node: ts.Node): ts.Expression | undefined {
  if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node) && !ts.isFunctionDeclaration(node)) return undefined;
  const body = node.body;
  if (body === undefined || !ts.isBlock(body)) return body;
  const only = body.statements.length === 1 ? body.statements[0] : undefined;
  return only !== undefined && ts.isReturnStatement(only) ? only.expression : undefined;
}

/**
 * The rows a table gives its tests, each as it is written, or nothing where the text does not tell: written out, spread, taken by index or name, or made one for one by `map`, `flatMap`, `Object` or a function of
 * one expression. Whatever else cuts, filters or builds a table is not read.
 */
function rowsOf(table: ts.Node, load: Load, seen: ReadonlySet<ts.Node> = new Set()): readonly ts.Node[] | undefined {
  const node = unwrapped(table);
  if (seen.has(node)) return undefined;
  const within = new Set([...seen, node]);
  const rows = (each: ts.Node) => rowsOf(each, load, within);
  const all = (parts: readonly ts.Node[], of: (part: ts.Node) => readonly ts.Node[] | undefined) =>
    parts.reduce<readonly ts.Node[] | undefined>((found, part) => {
      const more = of(part);
      return found === undefined || more === undefined ? undefined : [...found, ...more];
    }, []);
  if (ts.isArrayLiteralExpression(node)) {
    return all([...node.elements], (each) => {
      if (ts.isSpreadElement(each)) return rows(each.expression);
      if (ts.isIdentifier(each)) return [valueOf(each, load) ?? each];
      return ts.isElementAccessExpression(each) ? rows(each) : [each];
    });
  }
  if (ts.isObjectLiteralExpression(node)) return all([...node.properties], (each) => (ts.isSpreadAssignment(each) ? rows(each.expression) : [each]));
  if (ts.isIdentifier(node)) {
    const value = valueOf(node, load);
    return value === undefined ? undefined : rows(value);
  }
  if (ts.isElementAccessExpression(node)) {
    const index = node.argumentExpression;
    const found = ts.isNumericLiteral(index) ? rows(node.expression)?.[Number(index.text)] : undefined;
    return found === undefined ? undefined : [found];
  }
  if (!ts.isCallExpression(node)) return undefined;
  const [first] = node.arguments;
  if (ts.isPropertyAccessExpression(node.expression)) {
    const { expression: source, name } = node.expression;
    if (ts.isIdentifier(source) && source.text === 'Object') return first !== undefined && ['entries', 'keys', 'values', 'fromEntries'].includes(name.text) ? rows(first) : undefined;
    const made = first === undefined ? undefined : givenBy(first);
    if (made === undefined) return undefined;
    if (name.text === 'map') return rows(source);
    return name.text === 'flatMap' && (rows(made)?.length ?? 0) > 0 ? rows(source) : undefined;
  }
  if (!ts.isIdentifier(node.expression)) return undefined;
  const value = valueOf(node.expression, load);
  const made = value === undefined ? undefined : givenBy(value);
  return made === undefined ? undefined : rows(made);
}

/** Whether what stands beside the title leaves the test run: its body, a time limit, or options that name nothing that skips. */
function runsWith(argument: ts.Expression, load: Load): boolean {
  const written = unwrapped(argument);
  const value = ts.isIdentifier(written) ? valueOf(written, load) : written;
  if (value === undefined) return false;
  if (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isFunctionDeclaration(value) || ts.isNumericLiteral(value)) return true;
  return ts.isObjectLiteralExpression(value) && value.properties.every((each) => each.name !== undefined && HARMLESS.has(each.name.getText()));
}

const returns = (node: ts.Node): boolean => ts.isReturnStatement(node) || (!ts.isFunctionLike(node) && ts.forEachChild(node, (child) => returns(child) || undefined) === true);

const tablesOf = (callee: ts.Expression): readonly ts.Node[] => (ts.isCallExpression(callee) ? [...callee.arguments] : ts.isTaggedTemplateExpression(callee) ? [callee.template] : []);

/**
 * A case is a test the file always registers: reached from the top through suites alone, never under a condition, a loop, a function of its own or after a return, and neither it nor a suite of it left out.
 * A test of a table is a case only by a row that the table gives.
 */
export function declaresCase(source: string, suite: string, title: string, row?: string, path = 'case.test.ts', load: Load = () => undefined): boolean {
  const file = parsed(path, source);
  const holds = (tables: readonly ts.Node[]): boolean => {
    if (tables.length === 0) return row === undefined;
    return row !== undefined && tables.some((table) => rowsOf(table, load)?.some((each) => each.getText().includes(row)) === true);
  };
  const declares = (call: ts.CallExpression, suites: readonly string[], tables: readonly ts.Node[]): boolean => {
    const root = rootOf(call.expression);
    const name = titleOf(call);
    if (name === undefined || (root !== 'describe' && root !== 'it' && root !== 'test') || leftOut(call.expression)) return false;
    if (!call.arguments.slice(1).every((each) => runsWith(each, load))) return false;
    const held = [...tables, ...tablesOf(call.expression)];
    if (root !== 'describe') return name === title && suites.join(' > ') === suite && holds(held);
    const body = call.arguments.find((each) => ts.isArrowFunction(each) || ts.isFunctionExpression(each))?.body;
    if (body === undefined) return false;
    if (ts.isBlock(body)) return reached(body.statements, [...suites, name], held);
    return ts.isCallExpression(body) && declares(body, [...suites, name], held);
  };
  const reached = (statements: ts.NodeArray<ts.Statement>, suites: readonly string[], tables: readonly ts.Node[]): boolean => {
    for (const statement of statements) {
      if (returns(statement)) return false;
      if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) && declares(statement.expression, suites, tables)) return true;
    }
    return false;
  };
  return reached(file.statements, [], []);
}
