import ts from 'typescript';

/** The first name of a call as it is written: `it` of `it.each(table)(…)`. */
function rootOf(callee: ts.Expression): string | undefined {
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee) || ts.isCallExpression(callee) || ts.isTaggedTemplateExpression(callee)) return rootOf(ts.isTaggedTemplateExpression(callee) ? callee.tag : callee.expression);
  return undefined;
}

const titleOf = (call: ts.CallExpression): string | undefined => {
  const [first] = call.arguments;
  return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
};

/** What the file holds under each name it gives a value. */
function namedIn(file: ts.SourceFile): ReadonlyMap<string, ts.Node> {
  const named = new Map<string, ts.Node>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) named.set(node.name.text, node.initializer);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return named;
}

/** The text of a table, with the text of each value of the file it names. */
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

/**
 * Whether the file declares a test of this title in exactly these suites and, for a row of a table, whether the table of the test or of one of its suites holds the row. A title or a row that only stands
 * somewhere else in the file does not count.
 */
export function declaresCase(source: string, suite: string, title: string, row?: string): boolean {
  const file = ts.createSourceFile('case.test.ts', source, ts.ScriptTarget.ESNext, true);
  const named = namedIn(file);
  const visit = (node: ts.Node, suites: readonly string[], tables: readonly ts.Node[]): boolean => {
    if (ts.isCallExpression(node)) {
      const root = rootOf(node.expression);
      const name = titleOf(node);
      if (name !== undefined && (root === 'describe' || root === 'it' || root === 'test')) {
        const held = ts.isCallExpression(node.expression) ? [...tables, ...node.expression.arguments] : tables;
        if (root === 'describe') return node.arguments.some((each) => visit(each, [...suites, name], held));
        return name === title && suites.join(' > ') === suite && (row === undefined || held.some((table) => textOf(table, file, named).includes(row)));
      }
    }
    return ts.forEachChild(node, (child) => visit(child, suites, tables) || undefined) === true;
  };
  return visit(file, [], []);
}
