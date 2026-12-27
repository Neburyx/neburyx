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

function namedIn(file: ts.SourceFile): ReadonlyMap<string, ts.Node> {
  const named = new Map<string, ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) named.set(node.name.text, node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return named;
}

function textOf(table: ts.Node, file: ts.SourceFile, named: ReadonlyMap<string, ts.Node>, seen = new Set<string>()): string {
  const texts = [table.getText(file)];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !seen.has(node.text)) {
      const value = named.get(node.text);
      if (value !== undefined) {
        seen.add(node.text);
        texts.push(textOf(value, file, named, seen));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(table);
  return texts.join('\n');
}

/** A title or a row that only stands somewhere else in the file does not count, nor does a test or a suite that may be left out. */
export function declaresCase(source: string, suite: string, title: string, row?: string): boolean {
  const file = ts.createSourceFile('case.test.ts', source, ts.ScriptTarget.ESNext, true);
  const named = namedIn(file);
  const visit = (node: ts.Node, suites: readonly string[], tables: readonly ts.Node[]): boolean => {
    if (ts.isCallExpression(node)) {
      const root = rootOf(node.expression);
      const name = titleOf(node);
      if (name !== undefined && (root === 'describe' || root === 'it' || root === 'test')) {
        if (leftOut(node.expression)) return false;
        const held = ts.isCallExpression(node.expression) ? [...tables, ...node.expression.arguments] : tables;
        if (root === 'describe') return node.arguments.some((each) => visit(each, [...suites, name], held));
        return name === title && suites.join(' > ') === suite && (row === undefined || held.some((table) => textOf(table, file, named).includes(row)));
      }
    }
    return ts.forEachChild(node, (child) => visit(child, suites, tables) || undefined) === true;
  };
  return visit(file, [], []);
}
