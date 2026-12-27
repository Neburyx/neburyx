// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

/**
 * The calls whose answer a source gave and the app may keep and draw again, each with the only files that may make it. A file here hands the answer to this folder, which decides whether it is still drawn, copied, sent or saved.
 * A new caller fails the test: hold the answer through this folder, then list the caller.
 */
const HELD: Readonly<Record<string, readonly string[]>> = {
  runTemplate: ['access/runs-held.ts'],
  runPattern: ['access/runs-held.ts'],
  runSavedPattern: ['access/runs-held.ts'],
  previewPattern: ['access/runs-held.ts', 'patterns/builder/use-words.ts'],
  ask: ['access/ask-held.ts'],
  askContinue: ['access/ask-held.ts'],
  assistantTurn: ['assistant/use-assistant.ts'],
  assistantThread: ['assistant/stored-thread.ts', 'assistant/use-thread-sync.ts'],
  listAssistantThreads: ['assistant/chat-list/use-chat-list.ts'],
  summarize: ['access/summary-held.ts'],
  copyToNotes: ['summary/use-summary.ts'],
  readAiNotes: ['access/kept-reads.ts'],
  readScreening: ['access/kept-reads.ts'],
  getAgentRunStatus: ['access/kept-reads.ts'],
  getAgentRunResult: ['access/kept-reads.ts'],
  getAgentRunCheckedList: ['access/kept-reads.ts'],
  getAgentRunContinuation: ['access/kept-reads.ts'],
  getSavedCheckedList: ['access/kept-reads.ts'],
  lookupDestinations: ['access/lookup-held.ts'],
  lookupPrepare: ['access/lookup-held.ts'],
  lookupSend: ['access/lookup-held.ts'],
  createExport: ['exports/export-dialog.tsx', 'table/use-table-csv.ts'],
  downloadExport: ['exports/export-dialog.tsx', 'table/use-table-csv.ts'],
  createEvidencePack: ['exports/export-dialog.tsx'],
  evidencePackSummary: ['access/packs-held.ts'],
  listEvidencePacks: ['access/packs-held.ts'],
  downloadEvidencePack: ['access/packs-held.ts', 'exports/export-dialog.tsx'],
  listInvestigations: ['home/recent-store.ts'],
  listInvestigationPage: ['investigations-page/use-investigation-list.ts'],
  listOversightPage: ['investigations-page/use-investigation-list.ts'],
};

/** For a caller outside this folder, the module here that its answer is drawn through: the caller, or a file beside it, imports it. */
const DRAWN_THROUGH: Readonly<Record<string, string>> = {
  'assistant/use-assistant.ts': 'chat-held',
  'assistant/stored-thread.ts': 'chat-held',
  'assistant/use-thread-sync.ts': 'chat-held',
  'assistant/chat-list/use-chat-list.ts': 'held-access',
  'summary/use-summary.ts': 'summary-held',
  'exports/export-dialog.tsx': 'file-held',
  'table/use-table-csv.ts': 'file-held',
  'home/recent-store.ts': 'held-access',
  'investigations-page/use-investigation-list.ts': 'list-held',
};

/** Callers that keep no row of a source: the preview's words for the builder are of the person's own definition. */
const WORDS_ONLY = ['patterns/builder/use-words.ts'];

/** Reads that fill the canvas and the panels beside it: they are not held by this folder. */
const CANVAS = ['getEntity', 'getEdge', 'lookupEntity', 'openInvestigation', 'getInvestigation', 'readOversight', 'readRefs', 'searchEntities', 'searchMore', 'previewExpansion', 'graphCoverage', 'expandNeighbors', 'derivedNeighbors', 'findPaths'];

/** The application's own: accounts, settings, the profile, saved definitions and views, and writes whose reply carries nothing a source said. */
const APP = [
  'getMe',
  'getSignInFacts',
  'openSignIn',
  'signInWithPassword',
  'signInWithCode',
  'startSingleSignOn',
  'openLink',
  'finishLink',
  'signOut',
  'changePassword',
  'sessionLost',
  'getPreferences',
  'putPreferences',
  'getAiStatus',
  'getSources',
  'getProfile',
  'listTemplates',
  'validatePattern',
  'listPatterns',
  'savePattern',
  'changePattern',
  'deletePattern',
  'copyPattern',
  'clearAssistantThread',
  'lookupAssistantChats',
  'testSource',
  'lookupDeny',
  'getAgentPlan',
  'startAgentRun',
  'saveCheckedList',
  'cancelAgentRun',
  'decideAgentRun',
  'verifyLink',
  'saveDraft',
  'changeInvestigationStatus',
  'renameInvestigation',
  'deleteInvestigation',
  'restoreInvestigation',
  'deleteView',
  'saveView',
  'listViews',
  'renameView',
  'restoreView',
  'evidencePackStatus',
  'listOwnedViews',
];

/** Where a file is saved and where the clipboard is written, so that what is held leaves the page only from a place that asked. */
const SINKS: readonly { readonly what: string; readonly pattern: RegExp; readonly files: readonly string[] }[] = [
  { what: 'saving a file', pattern: /\bsaveFile\b|\bcreateObjectURL\b/u, files: ['access/file-held.ts', 'exports/save-file.ts'] },
  {
    what: 'writing to the clipboard',
    pattern: /navigator\.clipboard|\bClipboardItem\b|\bcopyText\b|\bCopyButton\b|\bwriteAllowed\b/u,
    files: [
      // what is held: judged before it is written
      'access/chat-held.ts',
      'access/clipboard-held.ts',
      // the canvas and its panels
      'compare/compare-panel.tsx',
      'inspector/properties-tab.tsx',
      'table/use-table-csv.ts',
      'workspace/copy-button.tsx',
      'workspace/copy-selection-ids.ts',
      // nothing of a source
      'first-run/setup-note.tsx',
      'workspace/clipboard.ts',
    ],
  },
];

/** Block comments and comments on a line of their own. */
const COMMENTS = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu;

/** Whether the code makes the call: on any receiver, handed on without being called, or taken out of the client by name. */
function names(text: string, method: string): boolean {
  const code = text.replace(COMMENTS, '');
  return [
    new RegExp(`\\.\\s*${method}\\s*(?:\\?\\.)?\\(`, 'u'),
    new RegExp(`[cC]lient\\s*\\??\\.\\s*${method}\\b`, 'u'),
    new RegExp(`\\{[^{}]*\\b${method}\\b[^{}]*\\}\\s*=\\s*[\\w.]*[cC]lient\\b`, 'u'),
    new RegExp(`[cC]lient\\s*(?:\\?\\.)?\\[\\s*['"]${method}['"]`, 'u'),
  ].some((form) => form.test(code));
}

/** What a set of files does that the register does not allow, and what the register says that no file does. */
function strays(files: Readonly<Record<string, string>>, held: Readonly<Record<string, readonly string[]>>): string[] {
  return Object.entries(held).flatMap(([method, allowed]) => {
    const callers = Object.keys(files).filter((file) => names(files[file] ?? '', method));
    return [...callers.filter((file) => !allowed.includes(file)).map((file) => `${file} calls ${method}`), ...allowed.filter((file) => !callers.includes(file)).map((file) => `${file} no longer calls ${method}`)];
  });
}

const NOT_SHIPPED = /\.test\.tsx?$|-kit\.tsx?$|harness\.tsx$|fixtures|test-data\.ts$|test-rig\.tsx$|test-utils\.tsx$|^dev\/|^api\/(?:client|fake-client)\.ts$/u;

const walk = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(folder, entry.name)) : [join(folder, entry.name)]));

const app: Readonly<Record<string, string>> = Object.fromEntries(
  walk(SRC)
    .map((path) => relative(SRC, path))
    .filter((path) => /\.tsx?$/u.test(path) && !NOT_SHIPPED.test(path))
    .map((path) => [path, readFileSync(join(SRC, path), 'utf8')]),
);

function clientMethods(): string[] {
  const source = readFileSync(join(SRC, 'api/client.ts'), 'utf8');
  const start = source.indexOf('export interface ApiClient');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  return [...body.matchAll(/^ {2}([a-zA-Z]+)\(/gmu)].map((match) => match[1] ?? '');
}

describe('what a source answered', () => {
  it('has every call of the client in one list', () => {
    const methods = clientMethods();
    expect(methods.length).toBeGreaterThan(80);
    const listed = [...Object.keys(HELD), ...CANVAS, ...APP];
    expect([...listed].sort()).toEqual([...methods].sort());
  });

  it('is asked for only where the register says', () => {
    expect(strays(app, HELD)).toEqual([]);
  });

  it('is drawn through this folder wherever a file outside it asks', () => {
    const callers = [...new Set(Object.values(HELD).flat())].filter((file) => !file.startsWith('access/') && !WORDS_ONLY.includes(file));
    expect(callers.sort()).toEqual(Object.keys(DRAWN_THROUGH).sort());
    for (const [caller, through] of Object.entries(DRAWN_THROUGH)) {
      const folder = caller.slice(0, caller.indexOf('/') + 1);
      const imports = Object.entries(app).some(([file, text]) => file.startsWith(folder) && text.includes(`access/${through}.js'`));
      expect(imports, `${caller} is drawn through access/${through}`).toBe(true);
    }
  });

  it('leaves the page only where the register says', () => {
    for (const { what, pattern, files } of SINKS) {
      const found = Object.keys(app).filter((file) => pattern.test((app[file] ?? '').replace(COMMENTS, '')));
      expect(found.sort(), what).toEqual([...files].sort());
    }
  });

  it('is judged by a rule that finds a new surface', () => {
    const held = { ask: ['access/ask-held.ts'] };
    const gate = { 'access/ask-held.ts': 'await client.ask(request)' };
    expect(strays(gate, held)).toEqual([]);
    for (const text of [
      'const answer = await client.ask(request);',
      'const answer = await source.ask(request);',
      'const answer = await client\n  .ask(request);',
      'const send = client.ask;',
      'const { ask } = useApiClient; const { ask: send } = apiClient;',
      "const send = client['ask'];",
    ]) {
      expect(strays({ ...gate, 'new/panel.tsx': text }, held), text).toEqual(['new/panel.tsx calls ask']);
    }
    for (const text of ['submit(run.ask)', 'const ask = run.ask;', '// client.ask(request)', 'if (presetRun.ask?.id !== id) return;']) expect(strays({ ...gate, 'new/panel.tsx': text }, held), text).toEqual([]);
    expect(strays({}, held)).toEqual(['access/ask-held.ts no longer calls ask']);
  });
});
