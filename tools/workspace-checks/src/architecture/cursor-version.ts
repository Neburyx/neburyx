import ts from 'typescript';
import { scriptKindOf } from './imports.js';
import { isInside } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const CURSOR_SCAN_ROOTS: readonly string[] = ['services', 'packages', 'ee'];

const VERSIONS: readonly string[] = ['policyVersion', 'version'];
/** A value that is the same for every decision. */
const FIXED = 'COMMUNITY_POLICY_VERSION';
const NAMES_A_BINDING = /\bfilterHash\b/;

function isScanned(path: string): boolean {
  if (!path.endsWith('.ts') || /\.test\.ts$|\.d\.ts$|test-support/.test(path) || /(^|\/)(testing|eval|test)\//.test(path)) return false;
  return isInside(path, 'services/api/src') || isInside(path, 'packages/contracts/src') || /^ee\/[^/]+\/src\//.test(path);
}

const nameOf = (property: ts.ObjectLiteralElementLike): string | undefined => (property.name !== undefined && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) ? property.name.text : undefined);

function fixed(value: ts.Expression): boolean {
  return ts.isStringLiteralLike(value) || (ts.isIdentifier(value) && value.text === FIXED);
}

/** What a binding holds as its version: the problem with it, or none. A version a spread might carry in is not one the binding shows, so it is written beside the spread. */
function faultOf(literal: ts.ObjectLiteralExpression): string | undefined {
  const version = literal.properties.find((property) => VERSIONS.includes(nameOf(property) ?? ''));
  if (version === undefined) return 'a list cursor is bound to no version of the access it was made under';
  return ts.isPropertyAssignment(version) && fixed(version.initializer) ? 'a list cursor is bound to a version that never changes' : undefined;
}

/** Every file of the server that reaches the application's signer, and what it signs: a cursor signed by hand has no binding for the rule above to read, so it says here what holds its version. */
const SIGNERS: Readonly<Record<string, string>> = {
  'packages/contracts/src/extension.ts': 'declares the signer a route is given',
  'services/api/src/app.ts': 'gives the signer to the routes of the extension',
  'services/api/src/profile/mount.ts': 'passes the signer to a request',
  'ee/ask/src/assistant/confirmation.ts': 'the plan of a waiting confirmation; refusing one made under another version is not done yet',
  'ee/ask/src/agent-run/model.ts': 'the mapping version as an audit event holds it, marked with its own version 1; no one is given it back',
  'ee/evidence/src/capture-route.ts': 'a reference to a person inside a pack, which is not a token and grants nothing',
  'ee/ask/src/assistant/thread-list-route.ts': 'the cursor of the chat list, which holds the version of the person\'s list of sources',
  'ee/ask/src/assistant/turn-route.ts': 'a hash of a question for the audit, which no one is given back',
  'ee/ask/src/questions/question-routes.ts': 'the hash of the parameters of a run, checked against the version of the decision beside it',
};
const NAMES_THE_SIGNER = /\bsignText\b/;

/** A new file that signs is reported until it says what it signs; an entry that no file answers to is reported too. */
export function checkCursorSigners(files: readonly SourceFile[], signers: Readonly<Record<string, string>> = SIGNERS): Violation[] {
  const found = files.filter((file) => isScanned(file.path) && NAMES_THE_SIGNER.test(file.text)).map((file) => file.path);
  const unknown: Violation[] = found.filter((path) => !Object.hasOwn(signers, path)).map((path) => ({ rule: 'cursor-version', file: path, line: 1, specifier: 'signText', reason: 'a file that signs does not say what it signs and which version that holds' }));
  const stale: Violation[] = Object.keys(signers)
    .filter((path) => !found.includes(path))
    .map((path) => ({ rule: 'cursor-version', file: 'tools/workspace-checks/src/architecture/cursor-version.ts', line: 1, specifier: path, reason: 'the list of signers names a file that does not sign' }));
  return [...unknown, ...stale];
}

/** A cursor binding is an object that names a filter hash and a target. Each must take the version of the person's decision, so that no cursor outlives it. */
export function checkCursorVersion(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (!isScanned(file.path) || !NAMES_A_BINDING.test(file.text)) continue;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path));
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        const names = new Set(node.properties.map(nameOf));
        const fault = names.has('filterHash') && names.has('target') ? faultOf(node) : undefined;
        if (fault !== undefined) violations.push({ rule: 'cursor-version', file: file.path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, specifier: 'filterHash', reason: fault });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return violations;
}
