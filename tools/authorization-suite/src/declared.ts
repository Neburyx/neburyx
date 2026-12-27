import ts from 'typescript';

const RUNNERS: ReadonlySet<string> = new Set(['describe', 'it', 'test']);
/** The members of a runner that leave the other tests of the file as they are; `only` would leave them out of a run. */
const BESIDE_OTHERS: ReadonlySet<string> = new Set(['each', 'fails', 'runIf', 'skip', 'skipIf', 'todo']);
const BEFORE_HOOKS: ReadonlySet<string> = new Set(['beforeAll', 'beforeEach']);
const AROUND_HOOKS: ReadonlySet<string> = new Set(['aroundAll', 'aroundEach']);

const unwrapped = (node: ts.Node): ts.Node => (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? unwrapped(node.expression) : node);

/** The runner a callee is `each` of. */
const eachOf = (node: ts.Node): ts.Identifier | undefined =>
  ts.isPropertyAccessExpression(node) && node.name.text === 'each' && ts.isIdentifier(node.expression) && RUNNERS.has(node.expression.text) ? node.expression : undefined;

function identifiersOf(file: ts.SourceFile): readonly ts.Identifier[] {
  const found: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The name of a member of something else, which stands for no binding of the file. */
const isMemberName = (node: ts.Identifier): boolean => (ts.isPropertyAccessExpression(node.parent) || ts.isPropertyAssignment(node.parent)) && node.parent.name === node;

/** A function written where it is used that asks for nothing, so it has no test context to skip with. */
const takesNothing = (node: ts.Node | undefined): boolean => node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parameters.length === 0;

const fromVitest = (node: ts.ImportSpecifier): boolean => node.propertyName === undefined && ts.isStringLiteralLike(node.parent.parent.parent.moduleSpecifier) && node.parent.parent.parent.moduleSpecifier.text === 'vitest';

/** `it`, `describe` and `test` are those of Vitest, and nothing in the file skips from inside a test or a hook. */
function runsAsWritten(identifiers: readonly ts.Identifier[]): boolean {
  return identifiers.every((each) => {
    if (each.text === 'skip') return ts.isPropertyAccessExpression(each.parent) && each.parent.name === each && ts.isIdentifier(each.parent.expression) && RUNNERS.has(each.parent.expression.text);
    const { parent } = each;
    if (AROUND_HOOKS.has(each.text)) return false;
    if (BEFORE_HOOKS.has(each.text)) return ts.isImportSpecifier(parent) ? fromVitest(parent) : ts.isCallExpression(parent) && parent.expression === each && takesNothing(parent.arguments[0]);
    if (!RUNNERS.has(each.text) || isMemberName(each)) return true;
    if (ts.isImportSpecifier(parent)) return fromVitest(parent);
    return (ts.isCallExpression(parent) && parent.expression === each) || (ts.isPropertyAccessExpression(parent) && parent.expression === each && BESIDE_OTHERS.has(parent.name.text));
  });
}

const isBinding = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (ts.isImportClause(parent) || ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent)) return true;
  return (ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent)) && parent.name === node;
};

const isReadonlyArray = (node: ts.TypeNode | undefined): boolean => node !== undefined && ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword;

const isAsConst = (node: ts.Expression): boolean => ts.isAsExpression(node) && ts.isTypeReferenceNode(node.type) && node.type.typeName.getText() === 'const';

/** The one binding of a name in the file, where it is a constant array the type check lets nothing change: written `as const`, or typed `readonly`. */
function ownTable(name: string, identifiers: readonly ts.Identifier[]): ts.ArrayLiteralExpression | undefined {
  const bindings = identifiers.filter((each) => each.text === name && isBinding(each));
  const declared = bindings.length === 1 ? bindings[0]?.parent : undefined;
  if (declared === undefined || !ts.isVariableDeclaration(declared) || (ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const) === 0 || declared.initializer === undefined) return undefined;
  if (!isReadonlyArray(declared.type) && !isAsConst(declared.initializer)) return undefined;
  const value = unwrapped(declared.initializer);
  return ts.isArrayLiteralExpression(value) ? value : undefined;
}

/** The rows written in a table, or in a table of the file that it names or spreads; nothing for any other table. */
function rowsOf(table: ts.Node, identifiers: readonly ts.Identifier[]): readonly ts.Node[] | undefined {
  const node = unwrapped(table);
  if (ts.isIdentifier(node)) {
    const own = ownTable(node.text, identifiers);
    return own === undefined ? undefined : rowsOf(own, identifiers);
  }
  if (!ts.isArrayLiteralExpression(node)) return undefined;
  const rows: ts.Node[] = [];
  for (const element of node.elements) {
    if (!ts.isSpreadElement(element)) rows.push(unwrapped(element));
    else {
      const spread = ts.isIdentifier(element.expression) ? rowsOf(element.expression, identifiers) : undefined;
      if (spread === undefined) return undefined;
      rows.push(...spread);
    }
  }
  return rows;
}

const textIn = (node: ts.Node | undefined): string | undefined => {
  const written = node === undefined ? undefined : unwrapped(node);
  return written !== undefined && ts.isStringLiteralLike(written) ? written.text : undefined;
};

/** The title a row gives: each `%s` is the next column written in the row, each `$key` the property written under that key. No other form of a title is read. */
function titleWith(written: string, row: ts.Node): string | undefined {
  const columns = ts.isArrayLiteralExpression(row) ? row.elements : [row];
  const property = (key: string) => {
    const members = ts.isObjectLiteralExpression(row) ? row.properties : undefined;
    const written = members?.every(ts.isPropertyAssignment) === true ? members.find((each) => ts.isPropertyAssignment(each) && each.name.getText() === key) : undefined;
    return written !== undefined && ts.isPropertyAssignment(written) ? textIn(written.initializer) : undefined;
  };
  const marks = written.match(/%.|\$[A-Za-z_]\w*|\$./g) ?? [];
  if (marks.length === 0) return written;
  if (marks.every((mark) => mark === '%s')) {
    const values = marks.map((_mark, at) => textIn(columns[at]));
    return values.includes(undefined) ? undefined : written.split('%s').reduce((title, part, at) => `${title}${values[at - 1] ?? ''}${part}`);
  }
  if (!marks.every((mark) => /^\$[A-Za-z_]/.test(mark))) return undefined;
  const values = marks.map((mark) => property(mark.slice(1)));
  return values.includes(undefined) ? undefined : marks.reduce((title, mark, at) => title.replace(mark, () => values[at] ?? ''), written);
}

const returns = (node: ts.Node): boolean => ts.isReturnStatement(node) || (!ts.isFunctionLike(node) && ts.forEachChild(node, (child) => returns(child) || undefined) === true);

/**
 * Whether the file always registers a test of this suite and title, told from the few plain forms read here; anything else is no case, so that a file cannot seem to hold a test that a run leaves out.
 * A suite or a test is `describe`, `it` or `test`, called with a written title and a function and nothing else, or `each` of one of them over rows written in the file. It is reached from the top of the file
 * through such suites alone, under no condition, loop or function of its own and after no return. A plain test and a before hook take no parameter. The title is the one the file writes; `reported` is the one a
 * run gives it. Only this file is read: a case that another module sets aside is found by a run.
 */
export function declaresCase(source: string, suite: string, reported: string, written = reported): boolean {
  const file = ts.createSourceFile('case.test.ts', source, ts.ScriptTarget.ESNext, true);
  const identifiers = identifiersOf(file);
  if (!runsAsWritten(identifiers)) return false;
  const declares = (call: ts.CallExpression, suites: readonly string[]): boolean => {
    const [first, body] = call.arguments;
    const title = textIn(first);
    if (call.arguments.length !== 2 || title === undefined || body === undefined || !(ts.isArrowFunction(body) || ts.isFunctionExpression(body))) return false;
    const callee = call.expression;
    const table = ts.isCallExpression(callee) && callee.arguments.length === 1 ? callee : undefined;
    const runner = table === undefined ? callee : eachOf(table.expression);
    if (runner === undefined || !ts.isIdentifier(runner) || !RUNNERS.has(runner.text)) return false;
    const [rows] = table?.arguments ?? [];
    const titles = rows === undefined ? [title] : (rowsOf(rows, identifiers) ?? []).map((row) => titleWith(title, row));
    // a table passes its test the row and no test context; a plain test is passed one, and may hand it to what skips
    if (runner.text !== 'describe') return (table !== undefined || takesNothing(body)) && suites.join(' > ') === suite && title === written && titles.includes(reported);
    const within = (name: string): boolean => {
      const held = [...suites, name];
      return ts.isBlock(body.body) ? reached(body.body.statements, held) : ts.isCallExpression(body.body) && declares(body.body, held);
    };
    return titles.some((name) => name !== undefined && within(name));
  };
  const reached = (statements: ts.NodeArray<ts.Statement>, suites: readonly string[]): boolean => {
    for (const statement of statements) {
      if (returns(statement)) return false;
      if (ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression) && declares(statement.expression, suites)) return true;
    }
    return false;
  };
  return reached(file.statements, []);
}
