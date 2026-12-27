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
const BARE_NAME = /^[A-Za-z_$][\w$]*$/;

/** The text of a module a file imports by a relative path, or nothing where there is none. */
export type Load = (from: string, specifier: string) => { readonly path: string; readonly source: string } | undefined;

interface Module {
  readonly file: ts.SourceFile;
  readonly values: ReadonlyMap<string, ts.Node>;
  readonly imports: ReadonlyMap<string, { readonly specifier: string; readonly name: string }>;
}

function moduleOf(path: string, source: string): Module {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.ESNext, true);
  const values = new Map<string, ts.Node>();
  const imports = new Map<string, { specifier: string; name: string }>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) values.set(node.name.text, node.initializer);
    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) && RELATIVE.test(node.moduleSpecifier.text)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const each of bindings.elements) imports.set(each.name.text, { specifier: node.moduleSpecifier.text, name: (each.propertyName ?? each.name).text });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { file, values, imports };
}

/** A name of a member, which stands for no value of the file. */
const isMemberName = (node: ts.Identifier): boolean => (ts.isPropertyAssignment(node.parent) || ts.isPropertyAccessExpression(node.parent)) && node.parent.name === node;

function textOf(table: ts.Node, module: Module, load: Load, seen = new Set<string>()): string {
  const texts = [table.getText(module.file)];
  const follow = (name: string, from: Module): void => {
    const key = `${from.file.fileName} ${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    const value = from.values.get(name);
    if (value !== undefined) texts.push(textOf(value, from, load, seen));
    const imported = from.imports.get(name);
    if (imported === undefined) return;
    const found = load(from.file.fileName, imported.specifier);
    if (found !== undefined) follow(imported.name, moduleOf(found.path, found.source));
  };
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isMemberName(node)) follow(node.text, module);
    ts.forEachChild(node, visit);
  };
  visit(table);
  return texts.join('\n');
}

const returns = (node: ts.Node): boolean => ts.isReturnStatement(node) || (!ts.isFunctionLike(node) && ts.forEachChild(node, (child) => returns(child) || undefined) === true);

const tablesOf = (callee: ts.Expression): readonly ts.Node[] => (ts.isCallExpression(callee) ? [...callee.arguments] : ts.isTaggedTemplateExpression(callee) ? [callee.template] : []);

/**
 * A case is a test the file always registers: reached from the top through suites alone, never under a condition, a loop, a function of its own or after a return, and neither it nor a suite of it left out.
 * A test of a table is a case only by a row that the table, or what the table is made of, holds.
 */
export function declaresCase(source: string, suite: string, title: string, row?: string, path = 'case.test.ts', load: Load = () => undefined): boolean {
  const module = moduleOf(path, source);
  const holds = (tables: readonly ts.Node[]): boolean => {
    if (tables.length === 0) return row === undefined;
    return row !== undefined && !BARE_NAME.test(row) && tables.some((table) => textOf(table, module, load).includes(row));
  };
  const declares = (call: ts.CallExpression, suites: readonly string[], tables: readonly ts.Node[]): boolean => {
    const root = rootOf(call.expression);
    const name = titleOf(call);
    if (name === undefined || (root !== 'describe' && root !== 'it' && root !== 'test') || leftOut(call.expression)) return false;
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
  return reached(module.file.statements, [], []);
}
