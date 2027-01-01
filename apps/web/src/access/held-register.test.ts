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

/** The files that read the lists of saved work. A new one draws a row only where the list says it may, and asks about it only where it may ask. */
const LIST_READERS: readonly string[] = ['assistant/new-chat/new-chat-picker.tsx', 'investigations-page/investigations-page.tsx', 'investigations-page/use-investigation-list.ts'];

/**
 * The files that read by reference. Most fill the canvas or check what is held, but the answer names things in the source's words, so a new reader says here what it does with them: held, checked, or drawn
 * only under the access it was read under.
 */
const REF_READERS: Readonly<Record<string, readonly string[]>> = {
  readRefs: [
    // the check of what is held, and the reads made under its record
    'access/check-refs.ts',
    'access/refs-held.ts',
    'assistant/stored-reads.ts',
    // what fills the canvas and the panels beside it
    'draft/restore.ts',
    'exports/masked-read.ts',
    'leads/leads-read.ts',
    'mask/mask-switch.ts',
    // labels of listed rows, drawn only under the access they were read under
    'investigations-page/use-row-labels.ts',
  ],
};

/** How many places of a file make a call, where it is more than one: another place is another answer, so it fails the test until it is held too and counted here. */
const PLACES: Readonly<Record<string, number>> = {
  'access/runs-held.ts runTemplate': 2,
  'access/runs-held.ts runSavedPattern': 3,
  'access/runs-held.ts previewPattern': 3,
  'access/packs-held.ts listEvidencePacks': 2,
  'assistant/use-assistant.ts assistantTurn': 2,
  'assistant/stored-thread.ts assistantThread': 4,
  'assistant/chat-list/use-chat-list.ts listAssistantThreads': 3,
  'access/kept-reads.ts getAgentRunResult': 2,
  'access/kept-reads.ts getSavedCheckedList': 2,
  'exports/export-dialog.tsx createExport': 2,
  // both arms of the one call
  'access/refs-held.ts readRefs': 2,
};

/** For a caller outside this folder that draws what it asked for, the module here it is drawn through: the caller imports it itself, and a file beside it that does says nothing of it. */
const DRAWN_THROUGH: Readonly<Record<string, string>> = {
  'assistant/use-assistant.ts': 'chat-held',
  'assistant/chat-list/use-chat-list.ts': 'held-access',
  'summary/use-summary.ts': 'summary-held',
  'exports/export-dialog.tsx': 'file-held',
  'table/use-table-csv.ts': 'file-held',
  'investigations-page/use-investigation-list.ts': 'list-held',
};

/** A caller that only hands the answer to a store: what reads it back, and each file that does with the module here it draws through, or `counts` for one that says only how many there are. */
const HANDED_ON: readonly { readonly by: readonly string[]; readonly reads: RegExp; readonly readers: Readonly<Record<string, string>> }[] = [
  { by: ['assistant/stored-thread.ts', 'assistant/use-thread-sync.ts'], reads: /<StoredTurns\b/u, readers: { 'assistant/assistant-panel.tsx': 'chat-held' } },
  { by: ['home/recent-store.ts'], reads: /\buseRecentState\(\)/u, readers: { 'home/recent-list.tsx': 'held-access', 'home/library-cards.tsx': 'counts', 'first-run/use-start-page.ts': 'counts', 'home/recent-context.tsx': 'counts' } },
];

/** Callers that keep no row of a source: the preview's words for the builder are of the person's own definition. */
const WORDS_ONLY = ['patterns/builder/use-words.ts'];

/** Reads that fill the canvas and the panels beside it: they are not held by this folder. */
const CANVAS = ['getEntity', 'getEdge', 'lookupEntity', 'openInvestigation', 'getInvestigation', 'readOversight', 'readRefs', 'searchEntities', 'searchMore', 'previewExpansion', 'graphCoverage', 'expandNeighbors', 'derivedNeighbors', 'findPaths'];

/** The application's own: accounts, settings, the profile, saved definitions and views, and writes whose reply carries nothing a source said. */
const APP = [
  'getMe',
  'getAdminAudit',
  'createAuditExport',
  'downloadAuditExport',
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
  'getAdminAiData',
  'getAdminSettings',
  'testAiConnection',
  'getAdminOverview',
  'putAdminLimits',
  'putAdminSetting',
  'putAuditRetention',
  'putDayRetention',
  'putThreadRetention',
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
  'getAdminSources',
  'getAdminLimits',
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
  'getAdminUsers',
  'getAdminTeams',
  'getAdminTeamMembers',
  'postAdminTeam',
  'putAdminTeam',
  'deleteAdminTeam',
  'postAdminTeamMember',
  'deleteAdminTeamMember',
  'getAdminUserGrants',
  'putAdminUserGrants',
  'putAdminUserRole',
  'postAdminUserDisable',
  'postAdminUserEnable',
  'postAdminUserResetPassword',
  'postAdminUserResetMfa',
  'postAdminUserTransferInvestigations',
  'postAdminInvite',
  'getAdminInvites',
  'revokeAdminInvite',
];

/** Where a file is saved and where the clipboard is written, so that what is held leaves the page only from a place that asked. */
const SINKS: readonly { readonly what: string; readonly pattern: RegExp; readonly files: readonly string[] }[] = [
  // the audit page's file is of the trail, which the server judges again as it hands it out; the page saves it only while it is still the one that asked
  { what: 'saving a file', pattern: /\bsaveFile\b|\bcreateObjectURL\b|\bshowSaveFilePicker\b|\.download\s*=(?!=)/u, files: ['access/file-held.ts', 'admin/audit-export.tsx', 'exports/save-file.ts'] },
  {
    what: 'writing to the clipboard',
    pattern: /\bnavigator\s*(?:\?\.|\.)\s*clipboard\b|\bnavigator\s*\[|\{[^{}]*\bclipboard\b[^{}]*\}\s*=\s*(?:window\.)?navigator|\bwriteText\b|\bexecCommand\b|\bClipboardItem\b|\bcopyText\b|\bCopyButton\b|\bwriteAllowed\b/u,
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
      'admin/invite-user.tsx',
      'first-run/setup-note.tsx',
      'workspace/clipboard.ts',
    ],
  },
];

/** Block comments and comments on a line of their own. */
const COMMENTS = /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gmu;

/** The names a file gives the client: what it takes from `useApiClient()`, and what it declares as one. */
const clientNames = (code: string): readonly string[] => [...code.matchAll(/\b(\w+)\s*=\s*useApiClient\(\)|\b(\w+)\??\s*:\s*(?:Pick<\s*)?ApiClient\b/gu)].map((match) => match[1] ?? match[2] ?? '');

const read = new Map<string, { readonly code: string; readonly client: string }>();

/** A file without its comments, and the pattern of what stands for the client in it. */
function readOf(text: string): { readonly code: string; readonly client: string } {
  let known = read.get(text);
  if (known === undefined) {
    const code = text.replace(COMMENTS, '');
    known = { code, client: `(?:[cC]lient(?:\\(\\))?|\\b(?:${['api', ...clientNames(code)].join('|')})\\b)` };
    read.set(text, known);
  }
  return known;
}

/** How many places of the code make the call: on any receiver, handed on without being called, or taken out of the client by name. */
function places(text: string, method: string): number {
  const { code, client } = readOf(text);
  if (!code.includes(method)) return 0;
  const found = [
    new RegExp(`\\.\\s*${method}\\s*(?:\\?\\.)?\\(`, 'gu'),
    new RegExp(`${client}\\s*\\??\\.\\s*${method}\\b`, 'gu'),
    new RegExp(`\\{[^{}]*\\b${method}\\b[^{}]*\\}\\s*(?:=\\s*(?:[\\w.]*\\.)?\\w*${client}(?![\\w.])|:\\s*(?:Pick<\\s*)?ApiClient\\b)`, 'gu'),
    new RegExp(`${client}\\s*(?:\\?\\.)?\\[\\s*['"]${method}['"]`, 'gu'),
  ].flatMap((form) => [...code.matchAll(form)].map((match) => match.index + match[0].lastIndexOf(method)));
  return new Set(found).size;
}

const names = (text: string, method: string): boolean => places(text, method) > 0;

/** What a set of files does that the register does not allow, and what the register says that no file does. */
function strays(files: Readonly<Record<string, string>>, held: Readonly<Record<string, readonly string[]>>, counted: Readonly<Record<string, number>> = {}): string[] {
  return Object.entries(held).flatMap(([method, allowed]) => {
    const callers = Object.keys(files).filter((file) => names(files[file] ?? '', method));
    const recounted = callers
      .filter((file) => allowed.includes(file) && places(files[file] ?? '', method) !== (counted[`${file} ${method}`] ?? 1))
      .map((file) => `${file} calls ${method} in ${places(files[file] ?? '', method)} places`);
    return [...callers.filter((file) => !allowed.includes(file)).map((file) => `${file} calls ${method}`), ...allowed.filter((file) => !callers.includes(file)).map((file) => `${file} no longer calls ${method}`), ...recounted];
  });
}

/** What a file outside this folder may take from the gate: what it asks of an item, never its content. */
const FROM_GATE = ['Held', 'droppedOf', 'judge', 'madeOf', 'pressedHere', 'useAtOnce', 'useIn'];

/** The files outside this folder that take more from the gate, or take it whole. */
function rawReaders(files: Readonly<Record<string, string>>): string[] {
  return Object.entries(files).flatMap(([file, text]) => {
    if (file.startsWith('access/')) return [];
    const code = text.replace(COMMENTS, '');
    const whole = /(?:\*(?:\s+as\s+\w+)?\s+from\s+|import\(\s*)['"][./]*access\/gate\.js['"]/u.test(code);
    const taken = [...code.matchAll(/\{([^{}]*)\}\s*from\s+['"][./]*access\/gate\.js['"]/gu)].flatMap((match) => (match[1] ?? '').split(',').map((name) => name.trim().replace(/^type\s+/u, '').split(/\s+/u)[0] ?? ''));
    return [...(whole ? [`${file} takes the whole gate`] : []), ...taken.filter((name) => name !== '' && !FROM_GATE.includes(name)).map((name) => `${file} takes ${name}`)];
  });
}

/** The callers that do not draw through this folder themselves. */
const undrawn = (files: Readonly<Record<string, string>>, through: Readonly<Record<string, string>>): string[] =>
  Object.entries(through)
    .filter(([file, module]) => !new RegExp(`access/${module}\\.js'`, 'u').test(files[file] ?? ''))
    .map(([file, module]) => `${file} is not drawn through access/${module}`);

/** What reads a store back that the register does not allow. */
const misread = (files: Readonly<Record<string, string>>, { reads, readers }: (typeof HANDED_ON)[number]): string[] => {
  const found = Object.keys(files).filter((file) => reads.test((files[file] ?? '').replace(COMMENTS, '')));
  return [
    ...found.filter((file) => !(file in readers)).map((file) => `${file} reads it back`),
    ...Object.entries(readers).flatMap(([file, module]) => (module === 'counts' ? (/\.items\b/u.test(files[file] ?? '') ? [`${file} draws rows`] : []) : undrawn(files, { [file]: module }))),
  ];
};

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
    expect(strays(app, HELD, PLACES)).toEqual([]);
  });

  it('lists saved work only where the register says, as a row of the list carries its title', () => {
    const lists = (files: Readonly<Record<string, string>>): string[] => Object.keys(files).filter((file) => /\buseInvestigationList\b/u.test((files[file] ?? '').replace(COMMENTS, ''))).sort();
    expect(lists(app)).toEqual([...LIST_READERS].sort());
    expect(lists({ 'new/panel.tsx': 'const { state } = useInvestigationList(client, filters)' })).toEqual(['new/panel.tsx']);
  });

  it('is read by reference only where the register says', () => {
    expect(strays(app, REF_READERS, PLACES)).toEqual([]);
    expect(strays({ 'new/panel.tsx': 'const titles = await client.readRefs(request)' }, { readRefs: [] })).toEqual(['new/panel.tsx calls readRefs']);
  });

  it('is drawn through this folder wherever a file outside it asks', () => {
    const callers = [...new Set(Object.values(HELD).flat())].filter((file) => !file.startsWith('access/') && !WORDS_ONLY.includes(file));
    expect(callers.sort()).toEqual([...Object.keys(DRAWN_THROUGH), ...HANDED_ON.flatMap((handed) => handed.by)].sort());
    expect(undrawn(app, DRAWN_THROUGH)).toEqual([]);
    expect(HANDED_ON.flatMap((handed) => misread(app, handed))).toEqual([]);
  });

  it('is read out of the gate only in this folder', () => {
    expect(rawReaders(app)).toEqual([]);
  });

  it('is not held to be drawn through this folder because a file beside the caller is', () => {
    const files = { 'summary/use-summary.ts': 'await client.summarize(request)', 'summary/panel.tsx': "import { useDraft } from '../access/summary-held.js';" };
    expect(undrawn(files, { 'summary/use-summary.ts': 'summary-held' })).toEqual(['summary/use-summary.ts is not drawn through access/summary-held']);
    const stored = { by: [], reads: /\buseRecentState\(\)/u, readers: { 'home/list.tsx': 'held-access', 'home/cards.tsx': 'counts' } };
    const rows = { 'home/list.tsx': "import { useListedRows } from '../access/held-access.js'; useRecentState()", 'home/cards.tsx': 'useRecentState().list.data.counts' };
    expect(misread(rows, stored)).toEqual([]);
    expect(misread({ ...rows, 'new/panel.tsx': 'useRecentState()' }, stored)).toEqual(['new/panel.tsx reads it back']);
    expect(misread({ ...rows, 'home/cards.tsx': 'useRecentState().list.data.items' }, stored)).toEqual(['home/cards.tsx draws rows']);
    expect(misread({ ...rows, 'home/list.tsx': 'useRecentState()' }, stored)).toEqual(['home/list.tsx is not drawn through access/held-access']);
  });

  it('is judged by a rule that finds a raw reader', () => {
    expect(rawReaders({ 'new/panel.tsx': "import { type Held, useIn } from '../access/gate.js';" })).toEqual([]);
    for (const [text, found] of [
      ["import { contentOf } from '../access/gate.js';", 'takes contentOf'],
      ["import { madeOf, contentOf as read } from '../access/gate.js';", 'takes contentOf'],
      ["export { contentOf } from '../access/gate.js';", 'takes contentOf'],
      ["import * as gate from '../access/gate.js';", 'takes the whole gate'],
      ["export * from '../access/gate.js';", 'takes the whole gate'],
      ["const gate = await import('../access/gate.js');", 'takes the whole gate'],
    ]) {
      expect(rawReaders({ 'new/panel.tsx': text ?? '' }), text).toEqual([`new/panel.tsx ${found}`]);
    }
  });

  it('is judged by a rule that finds a new way out of the page', () => {
    for (const text of ['await navigator.clipboard.writeText(text)', 'const { clipboard } = navigator;', "navigator['clipboard']", 'deps.writeText(text)', 'link.download = name;', 'saveFile(file)', 'run(file, { save: saveFile })']) {
      expect(SINKS.some(({ pattern }) => pattern.test(text)), text).toBe(true);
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
      'const { ask } = api;',
      'const { ask } = useApiClient();',
      'const {\n    ask,\n  } = useApiClient();',
      'const send = api.ask;',
      'const source = useApiClient(); const { ask: send } = source;',
      'const run = ({ ask }: ApiClient) => ask;',
      'function panel(source: ApiClient) { const send = source.ask; }',
    ]) {
      expect(strays({ ...gate, 'new/panel.tsx': text }, held), text).toEqual(['new/panel.tsx calls ask']);
    }
    for (const text of ['submit(run.ask)', 'const ask = run.ask;', '// client.ask(request)', 'if (presetRun.ask?.id !== id) return;']) expect(strays({ ...gate, 'new/panel.tsx': text }, held), text).toEqual([]);
    expect(strays({}, held)).toEqual(['access/ask-held.ts no longer calls ask']);
    // a caller that is registered, and draws through this folder, asking once more for a copy of its own
    const twice = { 'access/ask-held.ts': 'await client.ask(request); const raw = await client.ask(request)' };
    expect(strays(twice, held)).toEqual(['access/ask-held.ts calls ask in 2 places']);
    expect(strays(twice, held, { 'access/ask-held.ts ask': 2 })).toEqual([]);
  });
});
