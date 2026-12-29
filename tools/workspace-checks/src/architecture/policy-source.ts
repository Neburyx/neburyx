import ts from 'typescript';
import { scriptKindOf } from './imports.js';
import { isInside } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const POLICY_SOURCE_SCAN_ROOTS: readonly string[] = ['services', 'apps', 'packages', 'tools', 'ee'];

/** The one module that asks the policy about a source. */
const RESOLVER = 'services/api/src/identity/source-decision.ts';
const METHODS: ReadonlySet<string> = new Set(['authorizeSource', 'decideSource']);
const NAMES_A_METHOD = /authorizeSource|decideSource/;

/** Tests and test support ask a policy to prove what it answers. */
function isExempt(path: string): boolean {
  return path === RESOLVER || /\.test\.[cm]?[jt]sx?$/.test(path) || isInside(path, 'services/api/src/testing');
}

function nameOf(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  if (ts.isBindingElement(node)) {
    const name = node.propertyName ?? node.name;
    return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
  }
  return undefined;
}

/** The functions of the resolver that take the policy's answer for a source and do not then hold it to the rules recorded for that source; and the resolver itself where nothing in it asks. */
function checkRecordedRules(file: SourceFile): Violation[] {
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path));
  const found: Violation[] = [];
  let asks = 0;
  const report = (node: ts.Node, specifier: string, reason: string) => found.push({ rule: 'policy-source', file: file.path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, specifier, reason });
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && 'body' in node && node.body !== undefined) {
      const calls = new Map<string, number>();
      const inside = (each: ts.Node): void => {
        if (ts.isCallExpression(each) && ts.isPropertyAccessExpression(each.expression)) calls.set(each.expression.name.text, each.pos);
        ts.forEachChild(each, inside);
      };
      inside(node.body);
      const asked = calls.get('decideSource');
      if (asked !== undefined) {
        asks += 1;
        if ((calls.get('confirmRules') ?? -1) < asked) report(node, 'confirmRules', 'what the policy decides for a source is held to the rules recorded for it before it is answered');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (asks === 0) report(source, 'decideSource', 'the resolver no longer asks the policy for a source in a function this check reads');
  return found;
}

/** The policy is asked about a source in one place, which refuses an answer the application cannot honor. A method taken off a policy anywhere else, to call it or to hand it on, is reported. */
export function checkPolicySource(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (file.path === RESOLVER) violations.push(...checkRecordedRules(file));
    if (isExempt(file.path) || !NAMES_A_METHOD.test(file.text)) continue;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path));
    const visit = (node: ts.Node): void => {
      const name = nameOf(node);
      if (name !== undefined && METHODS.has(name)) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        violations.push({ rule: 'policy-source', file: file.path, line, specifier: name, reason: `only ${RESOLVER} asks the policy about a source` });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return violations;
}
