import ts from 'typescript';
import { scriptKindOf } from './imports.js';
import { isInside } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const CACHE_SCAN_ROOTS: readonly string[] = ['services', 'packages', 'ee'];

const VERSIONED = 'follows the version';
const PER_CALL = 'lives for one request, turn or command';
const INFRASTRUCTURE = 'holds nothing a decision of a person covers';
const TESTS_ONLY = 'built by tests only';

/** Every collection of the server that outlives a call, by file and name, and how it follows a change of the decision of a person or why it need not. */
const CACHE_REGISTER: Readonly<Record<string, string>> = {
  'services/api/src/graph/degree-cache.ts entries': `${VERSIONED}: the role and the version of the source are in the key, and a restricted type gives no key`,
  'services/api/src/gate/schema-read-reuse.ts memo': `${VERSIONED}: the version of the source is in the key`,
  'services/api/src/gate/source-view.ts views': `${VERSIONED}: the restriction of the decision is in the key, and a view holds the mapping only, nothing read`,
  'services/api/src/gate/source-view.ts underSaved': `${VERSIONED}: kept under the view of one restriction and the saved limits it was made with, and holds the mapping and those limits only`,
  'services/api/src/masking/reveal-marks.ts marks': `${VERSIONED}: the version of the source is in the key, and a mark only spares a second event`,
  'ee/ask/src/assistant/screening-store.ts held': 'each result holds the version it was made under, and one made under another is refused',

  'services/api/src/sources/executor.ts newest': `${INFRASTRUCTURE}: the connection settings the newest read of a source asked for`,
  'services/api/src/gate/schema-read-tally.ts counters': `${INFRASTRUCTURE}: counts of schema reads by trace`,
  'services/api/src/gate/catalog.ts templates': `${INFRASTRUCTURE}: the query templates of the product`,
  'services/api/src/gate/normalize/model.ts entitiesByLabel': `${INFRASTRUCTURE}: the types of the mapping`,
  'services/api/src/gate/normalize/model.ts entitiesByType': `${INFRASTRUCTURE}: the types of the mapping`,
  'services/api/src/app.ts apiRoutes': `${INFRASTRUCTURE}: the routes of the application`,
  'services/api/src/app.ts appSeams': `${INFRASTRUCTURE}: the seams of each application`,
  'services/api/src/app.ts registeredRoutes': `${INFRASTRUCTURE}: the routes of each application`,
  'services/api/src/app.ts completed': `${INFRASTRUCTURE}: requests that have been answered`,
  'services/api/src/app.ts cancels': `${INFRASTRUCTURE}: the cancel of each request in progress`,
  'services/api/src/app.ts unmatched': `${INFRASTRUCTURE}: requests that matched no route`,
  'services/api/src/app.ts waiting': `${INFRASTRUCTURE}: requests in progress`,
  'services/api/src/app.ts inFlight': `${INFRASTRUCTURE}: requests in progress`,
  'services/api/src/app.ts getRoutesWithHead': `${INFRASTRUCTURE}: the routes of the application`,
  'services/api/src/audit/store-sink.ts submitted': `${INFRASTRUCTURE}: audit events being written`,
  'services/api/src/db/lookup.ts entries': `${INFRASTRUCTURE}: addresses of the database host`,
  'services/api/src/db/lookup.ts running': `${INFRASTRUCTURE}: lookups of the database host in progress`,
  'services/api/src/identity/request-checks.ts transports': `${PER_CALL}: keyed by the request`,
  'services/api/src/identity/request-principal.ts resolved': `${PER_CALL}: keyed by the request`,
  'services/api/src/identity/request-sources.ts asked': `${PER_CALL}: keyed by the person object made for one request`,
  'services/api/src/identity/release-check.ts states': `${PER_CALL}: keyed by the request`,
  'services/api/src/masking/floor.ts sent': `${PER_CALL}: keyed by the request`,
  'services/api/src/masking/reveal-permit.ts permits': `${PER_CALL}: keyed by the person object made for one request`,
  'services/api/src/lookup/running.ts running': `${INFRASTRUCTURE}: the cancel of each lookup in progress`,
  'services/api/src/rate/request-limiter.ts windows': `${INFRASTRUCTURE}: request counts by person and source`,
  'services/api/src/seams/read-slots.ts sources': `${INFRASTRUCTURE}: reads in progress by source`,
  'services/api/src/seams/read-slots.ts users': `${INFRASTRUCTURE}: reads in progress by person`,
  'services/api/src/source-ping/outcome-log.ts last': `${INFRASTRUCTURE}: whether a source answered`,
  'services/api/src/source-test/first-contact.ts inFlight': `${INFRASTRUCTURE}: checks of a source in progress`,
  'services/api/src/source-test/first-contact.ts attempts': `${INFRASTRUCTURE}: attempts to reach a source`,
  'services/api/src/source-test/usability.ts held': `${INFRASTRUCTURE}: what the check of a source found, the same for every person`,
  'services/api/src/source-test/usability.ts floors': `${INFRASTRUCTURE}: what the check of a source found, the same for every person`,
  'services/api/src/type-rules/against-record.ts said': `${INFRASTRUCTURE}: the sources whose differing rules the log has already named`,
  'services/api/src/sources/executor.ts drivers': `${INFRASTRUCTURE}: the connections to each source`,
  'services/api/src/sources/executor.ts pending': `${INFRASTRUCTURE}: connections being opened`,
  'services/api/src/watchlists/capability.ts kindsCache': `${INFRASTRUCTURE}: the identifier kinds of an operator's list`,
  'services/api/src/watchlists/registry.ts lists': `${INFRASTRUCTURE}: the operator's screening lists`,

  'services/api/src/source-ping/cache.ts states': `${INFRASTRUCTURE}: whether each source answered`,
  'ee/ask/src/assistant/tool-registry.ts known': `${PER_CALL}: the tool names of one turn`,
  'ee/ai-runtime/src/gate-reader.ts byName': `${PER_CALL}: the operations of one reader`,
  'ee/ai-runtime/src/tracing-guard.ts seen': `${INFRASTRUCTURE}: tracing variables of the process`,
  'ee/ai-runtime/src/tracing-guard.ts active': `${INFRASTRUCTURE}: tracing variables of the process`,
  'ee/ask/src/agent-run/lifecycle.ts live': `${INFRASTRUCTURE}: the runs in progress in this process, by ID`,
  'ee/ask/src/agent-run/lifecycle.ts reported': `${INFRASTRUCTURE}: run IDs already reported`,
  'ee/ask/src/agent-run/lifecycle.ts written': `${INFRASTRUCTURE}: run events already written`,
  'ee/ask/src/agent-run/run-store.ts rows': TESTS_ONLY,
  'ee/ask/src/agent-run/run-store.ts failing': TESTS_ONLY,
  'ee/ask/src/agent-run/run-store.ts expiryHeld': TESTS_ONLY,
  'ee/ask/src/agent-run/run-store.ts tombstones': TESTS_ONLY,
  'ee/ask/src/agent-run/run-store.ts writing': TESTS_ONLY,
  'ee/ask/src/agent-run/run-store.ts closedInvestigations': TESTS_ONLY,
  'ee/ask/src/assistant/pending-store.ts rows': TESTS_ONLY,
  'ee/ask/src/assistant/thread-store.ts threads': TESTS_ONLY,
  'ee/ask/src/assistant/thread-store.ts investigations': TESTS_ONLY,
  'ee/ask/src/assistant/thread-store.ts cleared': TESTS_ONLY,
  'ee/ask/src/assistant/thread-store.ts personal': TESTS_ONLY,
  'ee/ask/src/assistant/projection/build.ts counts': `${PER_CALL}: the counts of one projection`,
  'ee/ask/src/assistant/starter-turn.ts kinds': `${PER_CALL}: the tools of one turn`,
  'ee/ask/src/assistant/type-lines.ts lines': `${INFRASTRUCTURE}: an empty constant`,
  'ee/ask/src/assistant/type-lines.ts keys': `${INFRASTRUCTURE}: an empty constant`,
  'ee/ask/src/assistant/type-lines.ts entries': `${INFRASTRUCTURE}: an empty constant`,
  'ee/ask/src/assistant/type-lines.ts undescribed': `${INFRASTRUCTURE}: an empty constant`,
  'ee/ask/src/summary/core.ts keys': `${PER_CALL}: the citations of one summary`,
  'ee/ask/src/assistant/steps.ts deliveries': `${PER_CALL}: keyed by the request`,
  'ee/ask/src/assistant/steps.ts emitters': `${PER_CALL}: keyed by the request`,
  'ee/ask/src/assistant/told.ts requests': `${PER_CALL}: keyed by the request`,
  'ee/ask/src/assistant/thread-answer.ts ORIGINAL': `${INFRASTRUCTURE}: fixed names`,
  'ee/ask/src/assistant/thread-answer.ts ASK_EXPECTED': `${INFRASTRUCTURE}: fixed names`,
  'ee/ask/src/assistant/turn-audit.ts PROVENANCE': `${INFRASTRUCTURE}: fixed names`,
  'ee/assistant-agent/src/host-dispatch.ts held': `${PER_CALL}: the tools and step values of one run`,
  'ee/assistant-agent/src/host-dispatch.ts dispatchIds': `${PER_CALL}: the steps of one run`,
  'ee/assistant-agent/src/host-dispatch.ts issued': `${PER_CALL}: the steps of one run`,
  'ee/assistant-agent/src/host-dispatch.ts waits': `${PER_CALL}: the waits of one run`,
  'ee/assistant-agent/src/read-record.ts held': `${PER_CALL}: what one run read`,
  'ee/audit/src/anchor-log.ts seals': `${PER_CALL}: the seals one verify command reads`,
  'ee/auth/src/local-sign-in/challenges.ts held': `${INFRASTRUCTURE}: sign-ins in progress`,
  'ee/auth/src/sign-in-limits/throttle.ts held': `${INFRASTRUCTURE}: sign-in attempt counts`,
  'ee/auth/src/sso/pending.ts held': `${INFRASTRUCTURE}: sign-ins in progress`,
  'ee/auth/src/sso/pending.ts taken': `${INFRASTRUCTURE}: sign-ins already completed`,
  'ee/auth/src/sso/sign-out.ts held': `${INFRASTRUCTURE}: sign-outs in progress`,
};

const COLLECTIONS: ReadonlySet<string> = new Set(['Map', 'WeakMap', 'Set', 'WeakSet']);
/** A function whose name says that what it makes is kept. */
const BUILDS_A_LASTING_PART = /^(create[A-Z]|buildApp$|(build|init|make|open|setup|start)\w*(Cache|Memo|Pool|Registry|Store))/;
const NAMES_A_COLLECTION = /new (Weak)?(Map|Set)\b/;

/** A collection made with its members is kept like an empty one once something writes to it. */
const writesTo = (text: string, name: string): boolean => new RegExp(`(?<![\\w$])${name.replaceAll('$', '\\$')}\\.(add|clear|delete|set)\\(`).test(text);

/** Tests, test support and evaluation tooling are not part of the server. */
function isScanned(path: string): boolean {
  if (!path.endsWith('.ts') || /\.test\.ts$|\.d\.ts$|test-support/.test(path) || /(^|\/)(testing|eval|test)\//.test(path)) return false;
  return isInside(path, 'services/api/src') || isInside(path, 'packages/contracts/src') || /^ee\/[^/]+\/src\//.test(path);
}

function functionName(node: ts.SignatureDeclaration, source: ts.SourceFile): string {
  if (node.name !== undefined) return node.name.getText(source);
  const parent = node.parent;
  return ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) ? parent.name.getText(source) : '';
}

function heldAs(node: ts.Node, source: ts.SourceFile): string {
  for (let at: ts.Node = node.parent; !ts.isSourceFile(at); at = at.parent) {
    if (ts.isVariableDeclaration(at) || ts.isPropertyDeclaration(at) || ts.isPropertyAssignment(at)) return at.name.getText(source);
  }
  return '(unnamed)';
}

interface Collection {
  readonly key: string;
  readonly file: string;
  readonly line: number;
}

/** The collections, empty or written to, made at the top of a module, in a field of a class, or in a function that builds a part of the server which outlives the call. */
function collectionsOf(file: SourceFile): Collection[] {
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, scriptKindOf(file.path));
  const found: Collection[] = [];
  const visit = (node: ts.Node, lasting: boolean): void => {
    const inside = ts.isFunctionLike(node) ? lasting && BUILDS_A_LASTING_PART.test(functionName(node, source)) : lasting;
    if (inside && ts.isNewExpression(node) && ts.isIdentifier(node.expression) && COLLECTIONS.has(node.expression.text)) {
      const name = heldAs(node, source);
      if ((node.arguments?.length ?? 0) === 0 || writesTo(file.text, name)) found.push({ key: `${file.path} ${name}`, file: file.path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    }
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, true);
  return found;
}

/** A collection that outlives a call may keep what was read under one decision and serve it under another, so each says which it is. An entry that names no collection is reported too. */
export function checkCacheRegister(files: readonly SourceFile[], register: Readonly<Record<string, string>> = CACHE_REGISTER): Violation[] {
  const found = files.filter((file) => isScanned(file.path) && NAMES_A_COLLECTION.test(file.text)).flatMap(collectionsOf);
  const names = new Set(found.map((entry) => entry.key));
  const unregistered: Violation[] = found
    .filter((entry) => !Object.hasOwn(register, entry.key))
    .map((entry) => ({ rule: 'cache-register', file: entry.file, line: entry.line, specifier: entry.key, reason: 'a collection that outlives a call is not in the cache register' }));
  const stale: Violation[] = Object.keys(register)
    .filter((key) => !names.has(key))
    .map((key) => ({ rule: 'cache-register', file: 'tools/workspace-checks/src/architecture/cache-register.ts', line: 1, specifier: key, reason: 'the cache register names a collection that does not exist' }));
  return [...unregistered, ...stale];
}

/** The collections said to hold more than one request's or the process's own things: each has a row in the register of stored results too. */
export const keptAcrossDecisions = (register: Readonly<Record<string, string>> = CACHE_REGISTER): string[] =>
  Object.entries(register)
    .filter(([, how]) => ![INFRASTRUCTURE, PER_CALL, TESTS_ONLY].some((kind) => how.startsWith(kind)))
    .map(([key]) => key);
