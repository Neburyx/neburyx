import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CaseSummaryOutcome } from '@neburyx/contracts';
import type { AnalysisRoles, AskSourceFolder, AuditSink, ExtensionRequest, PackPatternList, ScreeningRoles, StoreContext, TypeDescriptions, WatchlistsCapability } from '@neburyx/contracts';
import { createMemoryAgentRunStore } from '../agent-run/run-store.js';
import { createPgSavedListStore } from '../agent-run/saved-list-store.js';
import type { AgentRunDeps, RunDispatchContext } from '../agent-run/lifecycle.js';
import { consideredPatterns, packPatternToolName, PLAN_CONSTANTS } from '../agent/plan.js';
import { createEnterpriseExtension } from '../index.js';
import { SHAPES, type Shape } from '../testing/analysis-rig.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { V, VIEW_BODY, answerOf, nodeOf, ok, rig, routeAsk } from '../testing/assistant-rig.js';
import { ANALYSIS_TOOL_NAMES } from '../testing/tool-allowlist.js';
import * as hostAgent from '@neburyx/ee-assistant-agent';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ceilingsOf } from './host-ceilings.js';
import { createScreeningStore } from './screening-store.js';
import { screeningOfferOf } from './screening-offer.js';
import { readAssistantSettings } from './settings.js';
import { offeredTwiceFailures, PATH_TOOL_OF_MODE, STARTER_READS } from './starter-offering.js';
import { productStarterOffer } from './starter-production.js';
import { createStarterTurn } from './starter-turn.js';
import type { StepScope } from './tool-step.js';
import { buildToolRegistry } from './tool-registry.js';
import { TEMPLATE_TOOL_LIST } from './tool-templates.js';
import { checkToolRegistry, policyToolOf, policyToolOfProduct, type PolicyContext, type PolicyTool } from './tool-policy.js';

interface Registered {
  readonly name: string;
  readonly tool: hostAgent.HostTool;
}
interface Composed {
  readonly options: Parameters<typeof hostAgent.createHostDispatch>[0];
  readonly tools: Registered[];
}

const composed: Composed[] = [];

vi.mock('@neburyx/ee-assistant-agent', async (importOriginal) => {
  const original = await importOriginal<typeof hostAgent>();
  return {
    ...original,
    createHostDispatch: (options: Parameters<typeof original.createHostDispatch>[0]) => {
      const dispatch = original.createHostDispatch(options);
      const entry: Composed = { options, tools: [] };
      composed.push(entry);
      const add = dispatch.addTool.bind(dispatch);
      const addTool: typeof dispatch.addTool = (tool, starter) => {
        const before = new Set(dispatch.offers().map((offer) => offer.name));
        const added = add(tool, starter);
        for (const offer of dispatch.offers()) if (!before.has(offer.name)) entry.tools.push({ name: offer.name, tool });
        return added;
      };
      return Object.assign(dispatch, { addTool });
    },
  };
});

interface Pack {
  readonly shape: Shape;
  readonly patterns: number;
}
/** Two packs' synthetic fixtures: the second has more patterns than a plan considers, so the cut comes from the plan and never from the test. */
const PACKS: readonly Pack[] = SHAPES.map((shape, index) => ({ shape, patterns: index === 0 ? 2 : PLAN_CONSTANTS.patternsMax + 3 }));
const [FIRST] = PACKS;
if (FIRST === undefined) throw new Error('the fixtures hold two packs');

const patternsOf = (pack: Pack): PackPatternList => ({
  version: `list-${pack.shape.party}`,
  patterns: Array.from({ length: pack.patterns }, (_, position) => ({
    id: `${pack.shape.party}-${position}`,
    label: `Pattern ${position}`,
    anchorType: pack.shape.party,
    form: { kind: 'preset', template: 'shared-attribute', parameters: { anchor: pack.shape.party, attribute: pack.shape.ident, via: pack.shape.plainRel } },
  })),
});
const rolesOf = ({ shape }: Pack): AnalysisRoles => ({
  actors: [shape.party],
  identifiers: [{ entityType: shape.ident, valueProperty: shape.number, valueClass: 'phone' }],
  relationships: [{ type: shape.rel, valueProperty: shape.amount, timeProperty: shape.when, unit: { kind: 'property', property: shape.code }, hasTime: true }],
  intermediaries: [],
});
const typesOf = ({ shape }: Pack): TypeDescriptions => ({
  entityTypes: [shape.party, shape.ident, shape.otherIdent].map((type) => ({ type, label: type, displayName: type })),
  relationshipTypes: [{ type: shape.rel }, { type: shape.plainRel }],
});

const SOURCE = 'src';
const STORE_CONTEXT: StoreContext = {
  databaseUrl: 'postgres://app@db.example.test:5432/none',
  poolSize: 1,
  connectionTimeoutMs: 1_000,
  statementTimeoutMs: 1_000,
  queryTimeoutMs: 1_000,
  newId: () => '0192f000-0000-7000-8000-000000000001',
  onConnectionError: () => undefined,
};
const notCalled = (): Promise<never> => Promise.reject(new Error('the composition reads nothing'));

/** The run dispatch the product composes, reached through the extension's own start: configured for the agent alone, its stores opening no connection. */
async function agentDeps(): Promise<{ readonly deps: AgentRunDeps; readonly close: () => Promise<void> }> {
  const seen: AgentRunDeps[] = [];
  const memory = createMemoryAgentRunStore();
  const extension = createEnterpriseExtension({
    agentStores: {
      runStore: () => ({ ...memory, close: async () => undefined }),
      auditReader: () => ({ read: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }), close: async () => undefined }),
    },
    savedListStore: createPgSavedListStore,
    onAgentCompose: (deps) => void seen.push(deps),
  });
  const outcome = await extension.configure?.({}, {}, { sourceIds: [SOURCE], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } });
  expect(outcome).toMatchObject({ ok: true });
  const mounted = extension.openStores?.(STORE_CONTEXT);
  const [deps] = seen;
  if (deps === undefined) throw new Error('the agent was not composed');
  return { deps, close: async () => mounted?.close() };
}

function runContext(deps: AgentRunDeps, pack: Pack): RunDispatchContext {
  const list = patternsOf(pack);
  const gate = { readElements: notCalled, readSourceElements: notCalled, askSourceReadable: notCalled, investigationReadable: notCalled, investigationAnchor: notCalled };
  const request = {
    principalId: 'p',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 't',
    signal: new AbortController().signal,
    packPatterns: () => list,
    analysisRoles: () => rolesOf(pack),
    typeDescriptions: () => typesOf(pack),
    gateFor: () => gate,
  } as unknown as ExtensionRequest;
  return {
    request,
    scope: { sourceId: SOURCE, investigationId: 'inv', mask: false, patternListVersion: list.version },
    limits: deps.limits,
    runCeilings: { steps: deps.limits.steps, reads: deps.limits.reads, rows: deps.limits.rows },
    usage: () => ({ steps: 0, reads: 0, rows: 0 }),
    modelCall: () => undefined,
    deadline: new AbortController().signal,
    referencesLeft: () => 1_000,
    noted: () => false,
  };
}

/** The tools the run's dispatch registered, each as the policy check reads it, and the context of that dispatch: its registered operations and its ceilings. */
async function composedAgent(pack: Pack): Promise<{ readonly tools: PolicyTool[]; readonly offered: readonly string[]; readonly context: PolicyContext; readonly analyses: readonly string[] }> {
  const { deps, close } = await agentDeps();
  composed.length = 0;
  const dispatch = deps.createDispatch(runContext(deps, pack));
  await close();
  const [entry] = composed;
  if (entry === undefined || composed.length !== 1) throw new Error('the run composed no dispatch, or more than one');
  const { options } = entry;
  return {
    tools: entry.tools.map(({ name, tool }) => policyToolOf(name, tool)),
    offered: entry.tools.map(({ name }) => name),
    context: {
      operations: (options.operations ?? []).map((operation) => operation.descriptor.name),
      ceilings: options.ceilings,
      ...(options.runCeilings === undefined ? {} : { runCeilings: options.runCeilings }),
    },
    analyses: dispatch.analyses ?? [],
  };
}

/** The names agent mode is offered for a pack, from the pack: the fixed tools of the plan, one pattern tool per pattern the plan considers, and the analysis tools. */
const expectedAgent = (pack: Pack): string[] => [
  'get_elements',
  'expand',
  ...Array.from({ length: consideredPatterns(patternsOf(pack).patterns, PLAN_CONSTANTS) }, (_, position) => packPatternToolName(position)),
  ...ANALYSIS_TOOL_NAMES,
];

describe.each(PACKS)('the registry agent mode composes for a pack', (pack) => {
  it('passes the policy check, one result per tool, and lists exactly the names derived from the pack', async () => {
    const { tools, offered, context, analyses } = await composedAgent(pack);
    const results = checkToolRegistry(tools, context);
    expect(results.filter((result) => !result.ok)).toEqual([]);
    expect(results.map((result) => result.name)).toEqual(expectedAgent(pack));
    expect(offered).toEqual(expectedAgent(pack));
    expect(analyses).toEqual(ANALYSIS_TOOL_NAMES);
  });
});

describe('a tool planted in the composed registry of agent mode', () => {
  const planted = (over: Partial<PolicyTool>): PolicyTool => ({ name: 'planted_tool', kinds: ['analysis'], schema: z.strictObject({ keys: z.array(z.string()) }), ...over });
  it.each([
    ['a fourth kind', planted({ kinds: ['writer'] }), 'the tool is of none of the three kinds'],
    ['an investigation argument', planted({ schema: z.strictObject({ keys: z.array(z.string()), investigationId: z.string() }) }), 'the arguments hold a scope field: investigationId'],
    ['a source argument', planted({ schema: z.strictObject({ keys: z.array(z.string()), sourceId: z.string() }) }), 'the arguments hold a scope field: sourceId'],
    ['a free operation', planted({ kinds: ['read'], operation: 'free_query' }), 'a read tool is bound to an operation the gate has not registered'],
    ['a query-text field', planted({ schema: z.strictObject({ cypher: z.string() }) }), 'the arguments hold a query field: cypher'],
  ])('fails the tool with %s and passes the others', async (_rule, tool, reason) => {
    const { tools, context } = await composedAgent(FIRST);
    const results = checkToolRegistry([...tools, tool], context);
    expect(results.at(-1)?.failures).toContain(reason);
    expect(results.slice(0, -1).every((result) => result.ok)).toBe(true);
  });

  it('fails every read with the ceiling it has not got, and passes the analyses, which do not need it', async () => {
    const { tools, context } = await composedAgent(FIRST);
    const { pages: _pages, ...rest } = context.ceilings;
    const results = checkToolRegistry(tools, { ...context, ceilings: rest });
    for (const result of results) expect(result.failures).toEqual(result.kind === 'read' ? ['the per-turn ceiling pages is not configured'] : []);
    expect(results.some((result) => result.kind === 'analysis')).toBe(true);
  });
});

/** The path tool of agent mode as it is built when it ships: over its own registered operation. */
function findPaths(pack: Pack): hostAgent.HostTool {
  const types = typesOf(pack).relationshipTypes.map((type) => type.type);
  const starter = hostAgent.findPathsTool({ sourceId: SOURCE, relationshipTypes: types, limits: { maxHops: 4, maxPaths: 25 }, record: () => 'c1' });
  const dispatch = hostAgent.createHostDispatch({
    request: { principalId: 'p', principalRole: 'investigator', previewOn: true, traceId: 't', signal: new AbortController().signal } as unknown as ExtensionRequest,
    scope: { sourceId: SOURCE, investigationId: 'inv', mask: false },
    durable: () => undefined,
    ceilings: { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: {
      steps: { setting: 'STEPS', max: 12 },
      pages: { setting: 'PAGES', max: 20 },
      references: { setting: 'REFERENCES', max: 100 },
      concurrentReads: { setting: 'CONCURRENT', max: 2 },
      hops: { setting: 'HOPS', max: 4 },
      rows: { setting: 'ROWS' },
    },
    operations: [hostAgent.findPathsOperation(types)],
    bindings: { [PATH_TOOL_OF_MODE.agent.name]: { operation: starter.operation } },
  });
  const implementation = dispatch.readTool(starter.spec);
  if (implementation === undefined) throw new Error('the path tool was not built');
  return { implementation: starter.wrap(implementation), kind: 'read', operation: starter.operation, rowsAtMost: starter.rowsAtMost };
}

describe('the path tool of agent mode, checked when it ships', () => {
  it.each(PACKS)('passes when present, and its absence changes no other result', async (pack) => {
    const { tools, context } = await composedAgent(pack);
    const without = checkToolRegistry(tools, context);
    const present = checkToolRegistry([...tools, policyToolOf(PATH_TOOL_OF_MODE.agent.name, findPaths(pack))], { ...context, operations: [...context.operations, PATH_TOOL_OF_MODE.agent.operation] });
    expect(present.at(-1)).toMatchObject({ name: PATH_TOOL_OF_MODE.agent.name, kind: 'read', ok: true, failures: [] });
    expect(present.slice(0, -1)).toEqual(without);
    expect(without.map((result) => result.name)).not.toContain(PATH_TOOL_OF_MODE.agent.name);
  });
});

const settings = (() => {
  const read = readAssistantSettings({});
  if (!read.ok) throw new Error('the default settings are not valid');
  return read.settings;
})();
const INTENTS = ['intent_one', 'intent_two'];
const folderOf = (names: readonly string[]): AskSourceFolder => ({
  classification: { text: 'c', sha256: 'c'.repeat(64) },
  intents: names.map((name) => ({ name, parameters: ['id'], kind: 'query', query: { text: 'q', sha256: 'q'.repeat(64) } })),
});
const watchlists: WatchlistsCapability = {
  lists: () => [
    {
      listId: 'list-one',
      version: 'v1',
      provenance: { source: 'An invented list' },
      sha256: 'c'.repeat(64),
      entryCount: { quality: 'exact', value: 1, scope: 'entries in the list' },
      loadedAt: '2026-12-01T00:00:00.000Z',
      identifierKinds: [],
    },
  ],
  screen: () => ({ ok: true, value: { matches: [], matched: { quality: 'exact', value: 0, scope: 'input' }, scanned: 0, complete: true } }),
};
const sink: AuditSink = { record: async () => undefined };

/** The Assistant's tools for one turn, from its own registration: the product registry, the starter tools over the host dispatch, and screening where its offer holds. */
function composedAssistant(pack: Pack, options: { readonly intents?: readonly string[]; readonly screening?: boolean } = {}) {
  composed.length = 0;
  const registry = buildToolRegistry({
    source: folderOf(options.intents ?? INTENTS),
    patterns: undefined,
    viewReadable: true,
    templateRunnable: () => true,
    typology: ['a line'],
    notes: true,
    summary: true,
  });
  const screeningRoles = new Map<string, ScreeningRoles>([[pack.shape.party, { names: [pack.shape.number], identifiers: [] }]]);
  const request = {
    principalId: 'p',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 't',
    signal: new AbortController().signal,
    readElements: notCalled,
    askSourceReadable: notCalled,
    investigationReadable: notCalled,
    analysisRoles: () => rolesOf(pack),
    typeDescriptions: () => typesOf(pack),
    ...(options.screening === false ? {} : { watchlists, screeningRoles: () => screeningRoles }),
  } as unknown as ExtensionRequest;
  const scope = { request, sourceId: SOURCE, investigationId: 'inv', mask: false, viewElementKeys: [] } as unknown as StepScope;
  const ledger = hostAgent.createStepLedger({ request, scope: { sourceId: SOURCE, investigationId: 'inv' }, durable: () => sink });
  const reserved = [...registry.tools.map((tool) => tool.name), 'answer'];
  const deadline = new AbortController().signal;
  const starter = createStarterTurn({
    offer: productStarterOffer({ settings: () => settings, durable: () => sink, rowsAllowed: (own) => own.maxRows }),
    scope,
    request,
    deadline,
    ledger,
    durable: () => sink,
    settings: { maxSteps: settings.maxSteps, rowsAllowed: settings.maxRows },
    product: () => ({ steps: 0, rows: 0 }),
    reserved,
    held: { refs: () => ({ entities: [], edges: [], aggregates: [], derived: [] }), viewKeys: () => [] },
  });
  const screening = screeningOfferOf({
    options: { store: () => createScreeningStore(), settings: () => ({ ceilings: ceilingsOf(settings), comparisons: 1_000, matchCap: 10 }) },
    scope,
    ledger,
    durable: () => sink,
    signal: deadline,
    deadline,
    reserved,
    stepsTaken: () => 0,
    maxSteps: settings.maxSteps,
  });
  const hosted = composed.flatMap((entry) => entry.tools.map(({ name, tool }) => ({ name, tool, options: entry.options })));
  const operations = [
    ...registry.tools.filter((tool) => tool.kind === 'intent' || tool.kind === 'template').map((tool) => tool.name),
    ...composed.flatMap((entry) => (entry.options.operations ?? []).map((operation) => operation.descriptor.name)),
  ];
  return { registry, starter, screening, hosted, operations };
}

/** The names the Assistant is offered: its own tools in registry order, then the starter tools, then screening. */
const expectedAssistant = (screening: boolean): string[] => [
  ...INTENTS,
  ...TEMPLATE_TOOL_LIST.map((tool) => tool.name),
  'view',
  'ai-summary',
  'ai-notes',
  'typology',
  'get_elements',
  ...ANALYSIS_TOOL_NAMES,
  ...(screening ? ['screen_list'] : []),
];

describe.each(PACKS)('the registry the Assistant composes for a pack', (pack) => {
  it('passes the policy check, one result per tool, and lists exactly its own tools, get_elements, the analyses and screen_list', () => {
    const { registry, hosted, operations } = composedAssistant(pack);
    const tools = [...registry.tools.map(policyToolOfProduct), ...hosted.map(({ name, tool }) => policyToolOf(name, tool))];
    const hostedResults = hosted.flatMap(({ name, tool, options }) =>
      checkToolRegistry([policyToolOf(name, tool)], { operations, ceilings: options.ceilings, ...(options.runCeilings === undefined ? {} : { runCeilings: options.runCeilings }) }),
    );
    const product = checkToolRegistry(registry.tools.map(policyToolOfProduct), { operations, ceilings: ceilingsOf(settings) });
    expect([...product, ...hostedResults].filter((result) => !result.ok)).toEqual([]);
    expect(hostedResults).toHaveLength(hosted.length);
    expect(checkToolRegistry(tools, { operations, ceilings: ceilingsOf(settings) }).map((result) => result.name)).toEqual(expectedAssistant(true));
  });

  it('is offered screen_list only where its offer holds', () => {
    expect(composedAssistant(pack).hosted.map(({ name }) => name)).toEqual(['get_elements', ...ANALYSIS_TOOL_NAMES, 'screen_list']);
    expect(composedAssistant(pack, { screening: false }).hosted.map(({ name }) => name)).toEqual(['get_elements', ...ANALYSIS_TOOL_NAMES]);
  });
});

describe('the names each mode is offered', () => {
  it.each(PACKS)("agent mode: the plan's tools, and no search or screening", async (pack) => {
    const { offered } = await composedAgent(pack);
    expect(offered).not.toContain('search_entities');
    expect(offered).not.toContain('screen_list');
    expect(offered.filter((name) => STARTER_READS.some((read) => read.name === name))).toEqual(['get_elements', 'expand']);
  });

  it.each(PACKS)('the Assistant: get_elements is its one starter read, no starter tool is offered beside its twin', (pack) => {
    const { registry, hosted } = composedAssistant(pack);
    const names = [...registry.tools.map((tool) => tool.name), ...hosted.map(({ name }) => name)];
    expect(names.filter((name) => STARTER_READS.some((read) => read.name === name) && registry.find(name) === undefined)).toEqual(['get_elements']);
    expect(offeredTwiceFailures(names)).toEqual([]);
  });

  it.each(PACKS)('the Assistant: a starter tool whose name a folder intent holds is omitted, not aliased', (pack) => {
    const { registry, hosted } = composedAssistant(pack, { intents: [...INTENTS, 'get_elements'] });
    expect(registry.find('get_elements')?.kind).toBe('intent');
    expect(hosted.map(({ name }) => name)).not.toContain('get_elements');
    expect(hosted.filter(({ name }) => name.startsWith('get_elements'))).toEqual([]);
  });
});

/** A name that says the tool reaches outside the source, keeps something or writes. */
const OUTWARD = /lookup|save|write|create|delete|update|canvas|send|notes_add|append/i;

describe('no tool of either mode reaches outside, keeps or writes', () => {
  it.each(PACKS)('agent mode offers only reads through the gate and analyses, none with an outward name, and no model call', async (pack) => {
    const { tools, offered } = await composedAgent(pack);
    expect(offered.filter((name) => OUTWARD.test(name))).toEqual([]);
    expect([...new Set(tools.flatMap((tool) => tool.kinds))].sort()).toEqual(['analysis', 'read']);
  });

  it.each(PACKS)('the Assistant offers no outward tool; its one tool that calls a model is the case summary, offered when the summary can be drafted', (pack) => {
    const { registry, hosted } = composedAssistant(pack);
    expect([...registry.tools.map((tool) => tool.name), ...hosted.map(({ name }) => name)].filter((name) => OUTWARD.test(name))).toEqual([]);
    expect(registry.tools.filter((tool) => tool.kind === 'ai-summary').map((tool) => tool.name)).toEqual(['ai-summary']);
    expect([...new Set(hosted.map(({ tool }) => tool.kind))].sort()).toEqual(['analysis', 'read', 'screening']);
  });
});

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const sourcesUnder = (folder: string): string[] =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true }).flatMap((entry) =>
    entry.isFile() && entry.name.endsWith('.ts') && !/\.test\.ts$|test-support\.ts$|\.d\.ts$/.test(entry.name) && !entry.parentPath.includes('testing') ? [join(entry.parentPath, entry.name)] : [],
  );
const AGENT_AND_ASSISTANT = [
  ...sourcesUnder('ask/src/agent'),
  ...sourcesUnder('ask/src/agent-run'),
  ...sourcesUnder('ask/src/assistant'),
  ...sourcesUnder('assistant-agent/src'),
  join(ROOT, 'ask/src/compose-agent.ts'),
];
/** The checked-list save route's own file, and the file that mounts it with the agent's routes. */
const SAVE_ROUTE_HOME = ['ask/src/agent-run/saved-list.ts', 'ask/src/compose-agent.ts'];

describe('the code of the agent and the Assistant, searched', () => {
  it('reads the files it searches', () => {
    expect(AGENT_AND_ASSISTANT.length).toBeGreaterThan(50);
  });

  it('imports no external-lookup module and names no lookup route', () => {
    const found = AGENT_AND_ASSISTANT.filter((file) => {
      const text = readFileSync(file, 'utf8');
      return /from '[^']*\/lookup(\/|\.js|')/.test(text) || text.includes('/v1/lookup');
    });
    expect(found.map((file) => relative(ROOT, file))).toEqual([]);
  });

  it('calls the checked-list save route nowhere but where it is built and mounted', () => {
    const found = AGENT_AND_ASSISTANT.filter((file) => !SAVE_ROUTE_HOME.includes(relative(ROOT, file))).filter((file) => {
      const text = readFileSync(file, 'utf8');
      return /createSaveCheckedListRoute\(/.test(text) || text.includes('/checked-lists');
    });
    expect(found.map((file) => relative(ROOT, file))).toEqual([]);
  });
});

describe('the one tool of the Assistant that calls a model', () => {
  afterAll(removeAskFolders);
  const outcome = (calls: number): CaseSummaryOutcome => ({
    status: 'ok',
    sentences: [{ text: `${V.title} A-1 is linked to ${V.title} A-2.`, cites: ['n1', 'n2'], storable: true }],
    citations: [
      { key: 'n1', kind: 'entity', ref: nodeOf('A-1').ref },
      { key: 'n2', kind: 'entity', ref: nodeOf('A-2').ref },
    ],
    coverage: { retrieval: 'x', summary: 'y' },
    removedCount: 0,
    sent: '',
    model: 'm',
    calls,
    summaryToken: 'tok',
  });
  const callsOf = async (calls: number): Promise<unknown> => {
    let next = 0;
    const steps = [ok('{"tool":"ai-summary","values":{}}'), ok('{"done":true}')];
    const r = await rig({
      reply: routeAsk('shared', { id: 'A-1' }),
      step: () => steps[Math.min(next++, steps.length - 1)] ?? ok('{"done":true}'),
      answer: ok(JSON.stringify({ sentences: [{ text: `${V.title} A-1 is linked to ${V.title} A-2.`, cites: ['a1'] }] })),
    });
    const answer = await answerOf(r.route.handler(r.request(VIEW_BODY, { caseSummarizer: { maxElements: 300, availability: () => ({ available: true }), summarize: async () => outcome(calls) } })));
    return (answer as { calls?: unknown }).calls;
  };

  it.each(PACKS)('is the case summary alone: no other tool of either mode is of a kind that calls a model', async (pack) => {
    const { registry, hosted } = composedAssistant(pack);
    expect(registry.tools.filter((tool) => tool.kind === 'ai-summary').map((tool) => tool.name)).toEqual(['ai-summary']);
    expect(hosted.every(({ tool }) => ['read', 'analysis', 'screening'].includes(tool.kind))).toBe(true);
    expect((await composedAgent(pack)).tools.every((tool) => tool.kinds.every((kind) => kind === 'read' || kind === 'analysis'))).toBe(true);
  });

  it("has every call it makes counted in the turn's calls", async () => {
    const two = await callsOf(2);
    const three = await callsOf(3);
    expect([two, three]).toEqual([6, 7]);
    expect(Number(three) - Number(two)).toBe(1);
  });
});
