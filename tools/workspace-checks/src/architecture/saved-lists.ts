import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const SAVED_LIST_SCAN_ROOTS: readonly string[] = ['services', 'apps', 'packages', 'tools', 'ee'];

const STORE_PATH = 'ee/ask/src/agent-run/saved-list-store.ts';
const ROUTE_PATH = 'ee/ask/src/agent-run/saved-list.ts';

/** The files that may name the saved lists' store: the route that saves a list, the composition that opens the store and hands it to the route, and the entries that export it. */
const STORE_IMPORTERS: ReadonlySet<string> = new Set([ROUTE_PATH, 'ee/ask/src/compose-agent.ts', 'ee/ask/src/index.ts', 'ee/ask/src/agent-run/index.ts']);

const INSERT = /\bINSERT\s+INTO\s+(?:"?public"?\s*\.\s*)?"?checked_lists"?\b/gi;
const REPLACE_CALL = /\.replaceOwn\(/g;
const STORE_IMPORT = /from\s+'[^']*saved-list-store(?:\.js)?'/g;
/** A use of the store's factory from the extension's entry: only the composition opens it. */
const FACTORY = /\bcreatePgSavedListStore\b/g;

/** Test files, their support modules and the test support folder build and drive the store to prove its rules, and this file names what it looks for. */
function isExempt(path: string): boolean {
  return /\.test\.[cm]?[jt]sx?$/.test(path) || /-test-support\.[cm]?[jt]s$/.test(path) || path.startsWith('services/api/src/testing/') || path === 'tools/workspace-checks/src/architecture/saved-lists.ts';
}

/** The host's code: its close, delete, purge and jobs and its own routes never read, count or name a saved list; the purge removes one by the table's cascade. */
const HOST_ZONE = 'services/api/src/';
/** The host's mapping of an extension's answers: the details of an already-saved refusal, and the extension's yes or no to whether the investigation has a saved list its readers are shown, which the read of an investigation carries. And the list of routes that take `mask`, which names the path of the read of a list to raise its mask, and the table of audit rules, which names each route with what it records and is read by its test, and the rules of the audit view, which name each audit action and resource type. */
const HOST_ALLOWED: ReadonlySet<string> = new Set(['services/api/src/profile/mount.ts', 'services/api/src/profile/compose.ts', 'services/api/src/masking/floor.ts', 'services/api/src/audit/route-rules.ts', 'services/api/src/audit/view-rules.ts', 'services/api/src/audit/view-details.ts']);
const HOST_MENTION = /checked_lists|checked-lists?\b|saved-list|savedList|SavedList|savedCheckedList|SavedCheckedList/g;

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

/**
 * A checked list is saved by one route and nothing else: no run end, no close, no read and no job stores one. The insert lives in the store alone, the store's replace is called by the route alone, and the store is named only where
 * the route and its composition need it. The host's own code never names one, so no close, purge, job or route of its own can depend on one, and it reveals nothing of one but the extension's yes or no to whether there is one, passed on to a reader of the investigation in its mapping alone.
 */
export function checkSavedLists(files: readonly SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  const report = (file: SourceFile, index: number, specifier: string, reason: string): void => void violations.push({ rule: 'saved-lists', file: file.path, line: lineOf(file.text, index), specifier, reason });
  for (const file of files) {
    if (isExempt(file.path)) continue;
    if (file.path.startsWith(HOST_ZONE) && !HOST_ALLOWED.has(file.path)) for (const match of file.text.matchAll(HOST_MENTION)) report(file, match.index ?? 0, match[0], 'the host\'s close, delete, purge, jobs and routes never touch a saved list: it goes with its investigation by the table\'s cascade');
    if (file.path !== STORE_PATH) for (const match of file.text.matchAll(INSERT)) report(file, match.index ?? 0, 'INSERT INTO checked_lists', 'a saved list is inserted by its store alone');
    if (file.path !== ROUTE_PATH) for (const match of file.text.matchAll(REPLACE_CALL)) report(file, match.index ?? 0, 'replaceOwn', 'a list is saved by the save route alone: no run end, close, read or job saves one');
    if (!STORE_IMPORTERS.has(file.path)) {
      for (const match of file.text.matchAll(STORE_IMPORT)) report(file, match.index ?? 0, 'saved-list-store', 'the saved lists\' store is named only by the save route and the composition that opens it');
      if (file.path !== STORE_PATH) for (const match of file.text.matchAll(FACTORY)) report(file, match.index ?? 0, 'createPgSavedListStore', 'the saved lists\' store is opened only by the extension\'s composition');
    }
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}
