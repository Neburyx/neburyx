import type { AnalysisRoles, AuditEvent, AuditSink, ElementRefs, ExtensionRequest, GraphEdge, GraphNode, GraphProperty, SummaryReading } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, createCoverageStore, createHostDispatch, createReadRecord, installAnalysisTools, type AnalysisSettings, type HostTool, type RunCeilings, type StarterAnalysisOptions, type StarterAnalysisTools } from '@neburyx/ee-assistant-agent';
import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { readAnalysisInput, type AnalysisInput } from '../assistant/analysis-input.js';
import { EDGE_ROLE, NODE_ROLES, type ProjectionRoles } from '../assistant/projection/roles.js';

export interface Shape {
  readonly name: string;
  readonly party: string;
  readonly ident: string;
  readonly otherIdent: string;
  readonly rel: string;
  readonly plainRel: string;
  readonly amount: string;
  readonly when: string;
  readonly code: string;
  readonly number: string;
}

/** Two packs' shapes: the names of types and properties come from here, never from the code under test. */
export const SHAPES: readonly Shape[] = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', otherIdent: 'node_j', rel: 'MOVES', plainRel: 'USES', amount: 'qty', when: 'seenAt', code: 'unitCode', number: 'num' },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', otherIdent: 'unit_j', rel: 'SHIFTS', plainRel: 'HOLDS', amount: 'sum', when: 'atTime', code: 'cur', number: 'val' },
];

const SOURCE = 'src';
const TEST_POLICY = { names: { maxElements: 'MAX_ELEMENTS', maxEdges: 'MAX_EDGES', maxPathLength: 'MAX_PATH', maxCycles: 'MAX_CYCLES', maxSteps: 'MAX_STEPS', deadlineMs: 'DEADLINE', maxWorkers: 'WORKERS' }, maxWorkersCeiling: 64 };
const runners = new Map<string, ReturnType<typeof analysisRunnerForTest>>();
/** One runner for each combination of settings, for the suites that need a pool of their own and the same pool every time they ask. */
export const runnerFor = (settings: AnalysisSettings): ReturnType<typeof analysisRunnerForTest> => {
  const key = JSON.stringify([settings.limits, settings.maxWorkers]);
  const held = runners.get(key) ?? analysisRunnerForTest(settings);
  runners.set(key, held);
  return held;
};
const declared = (roles: ProjectionRoles): AnalysisRoles => ({
  actors: [...roles.actors],
  identifiers: roles.identifiers.map((entry) => ({ entityType: entry.entityType, ...(entry.valueProperty === undefined ? {} : { valueProperty: entry.valueProperty }), ...(entry.valueClass === undefined ? {} : { valueClass: entry.valueClass }) })),
  relationships: roles.relationships.map((entry) => ({ type: entry.type, valueProperty: entry.valueProperty ?? '', ...(entry.timeProperty === undefined ? {} : { timeProperty: entry.timeProperty }), ...(entry.unit === undefined ? {} : { unit: entry.unit }), hasTime: entry.timeProperty !== undefined })),
  intermediaries: (roles.intermediaries ?? []).map((entry) => ({ entityType: entry.entityType, firstLeg: entry.firstLeg, secondLeg: entry.secondLeg, ...(entry.valueProperty === undefined ? {} : { valueProperty: entry.valueProperty }), ...(entry.timeProperty === undefined ? {} : { timeProperty: entry.timeProperty }), ...(entry.unit === undefined ? {} : { unit: entry.unit }), hasTime: entry.timeProperty !== undefined })),
});
export const prop = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text', masked = false): GraphProperty => ({ key, value, dataClass, masked });
export const node = (entityType: string, stableId: string, properties: GraphProperty[] = []): GraphNode => ({
  ref: { sourceId: SOURCE, entityType, stableId },
  display: { title: stableId, type: entityType },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
export const link = (type: string, from: GraphNode, to: GraphNode, stableId: string, properties: GraphProperty[] = []): GraphEdge => ({
  ref: { sourceId: SOURCE, type, from: from.ref.entityType, to: to.ref.entityType, stableId },
  from: from.ref,
  to: to.ref,
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties,
  evidenceRefs: [],
  qualityFlags: [],
});

export const rolesOf = (s: Shape, over: Partial<ProjectionRoles> = {}): ProjectionRoles => ({
  actors: [s.party],
  identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }],
  relationships: [{ type: s.rel, valueProperty: s.amount, timeProperty: s.when, unit: { kind: 'property', property: s.code } }],
  ...over,
});

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });

export interface RigOptions {
  /** The run's widening was cut: its input is a lower bound of what was asked for. */
  readonly wideningCut?: boolean;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly roles: ProjectionRoles;
  readonly limits?: { readonly maxElements: number; readonly maxEdges: number };
  readonly settings?: AnalysisSettings;
  readonly signal?: AbortSignal;
  readonly clock?: () => number;
  readonly steps?: number;
  readonly sink?: AuditSink;
  readonly reserved?: readonly string[];
  readonly runner?: StarterAnalysisOptions['runner'];
  readonly deadline?: AbortSignal;
  /** The run's own ceilings, counted with the turn's. */
  readonly runCeilings?: RunCeilings;
  /** Changes a tool before it is added to the dispatch, so a test can give a result the tools do not make themselves. */
  readonly onCollision?: 'omit' | 'alias';
  readonly wrapTools?: (tool: HostTool) => HostTool;
  /** An input read already, handed to every run in place of a new read: a heavy fixture is read once. */
  readonly preset?: AnalysisInput;
  /** The roles the mapping declares for the source; absent, every role the projection roles name is declared, so all four tools are installed. */
  readonly analysisRoles?: AnalysisRoles;
  /** Inputs handed to the runs in order, one for each run, in place of a read. */
  readonly presets?: readonly AnalysisInput[];
  /** The keys of the view the turn names. */
  readonly viewKeys?: readonly string[];
  /** Answers each read of the gate in place of the fixture. */
  readonly reader?: (refs: ElementRefs) => Promise<SummaryReading> | SummaryReading;
  /** The request has no investigation reader. */
  readonly noReader?: boolean;
  /** No durable audit writer is attached. */
  readonly noWriter?: boolean;
  /** Called when the input of a run has been read, so a test can act while the analysis itself is running. */
  readonly afterInput?: () => void;
}

export interface AnalysisRig {
  readonly dispatch: ReturnType<typeof createHostDispatch>;
  readonly tools: StarterAnalysisTools;
  readonly installed: readonly string[];
  readonly record: ReturnType<typeof createReadRecord>;
  readonly events: AuditEvent[];
  readonly reads: ElementRefs[];
  readonly scopes: { readonly sourceId: string; readonly investigationId?: string; readonly mask: boolean; readonly signal?: AbortSignal }[];
  readonly inputs: AnalysisInput[];
  readonly coverage: ReturnType<typeof createCoverageStore>;
  readonly input: () => Promise<AnalysisInput>;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<{ readonly text: string; readonly result: Record<string, unknown> }>;
}

/** The analysis tools registered on a real host dispatch over a request whose one reader answers the fixture: what reached the gate, what was recorded and what the model read. */
export function analysisRig(options: RigOptions): AnalysisRig {
  const events: AuditEvent[] = [];
  const reads: ElementRefs[] = [];
  const scopes: AnalysisRig['scopes'] = [];
  const inputs: AnalysisInput[] = [];
  const sink: AuditSink = checkedAuditSink<AuditSink>(options.sink ?? { record: async (event) => void events.push(event) });
  const controller = new AbortController();
  const request = {
    principalId: 'p',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 't',
    signal: options.signal ?? controller.signal,
    ...(options.noReader === true ? {} : { readElements: async (scope: AnalysisRig['scopes'][number], refs: ElementRefs): Promise<SummaryReading> => {
      reads.push(refs);
      scopes.push(scope);
      scope.signal?.throwIfAborted();
      const nodes = options.nodes.filter((entity) => refs.entities.some((ref) => ref.sourceId === entity.ref.sourceId && ref.entityType === entity.ref.entityType && ref.stableId === entity.ref.stableId));
      const aggregates = options.edges.filter((edge) => refs.aggregates.some((ref) => JSON.stringify(ref) === JSON.stringify(edge.ref)));
      const edges = [...aggregates, ...options.edges.filter((edge) => refs.edges.some((ref) => ref.sourceId === edge.ref.sourceId && 'type' in edge.ref && ref.type === edge.ref.type && ref.from === edge.ref.from && ref.to === edge.ref.to && ref.stableId === edge.ref.stableId))];
      return options.reader === undefined ? { nodes, edges, unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'page' }, uncounted: 0 } : options.reader(refs);
    } }),
  } as unknown as ExtensionRequest;
  const record = createReadRecord();
  record.add({
    entities: options.nodes.map((entity) => entity.ref),
    edges: options.edges.flatMap((edge) => ('type' in edge.ref ? [{ sourceId: edge.ref.sourceId, type: edge.ref.type, from: edge.ref.from, to: edge.ref.to, stableId: edge.ref.stableId }] : [])),
    aggregates: options.edges.flatMap((edge) => ('aggregate' in edge.ref ? [edge.ref] : [])),
    derived: [],
  });
  const limits = options.limits ?? { maxElements: (options.settings?.limits ?? ANALYSIS_LIMIT_DEFAULTS).maxElements, maxEdges: (options.settings?.limits ?? ANALYSIS_LIMIT_DEFAULTS).maxEdges };
  const durable = (): AuditSink | undefined => (options.noWriter === true ? undefined : sink);
  const coverage = createCoverageStore(durable);
  let counter = 0;
  const dispatch = createHostDispatch({
    request,
    scope: { sourceId: SOURCE, investigationId: 'inv', mask: false },
    durable,
    ceilings: { steps: options.steps ?? 12, reads: 400, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
    newId: () => `id-${(counter += 1)}`,
    record,
    ...(options.reserved === undefined ? {} : { reserved: options.reserved }),
    ...(options.deadline === undefined ? {} : { deadline: options.deadline }),
    ...(options.runCeilings === undefined ? {} : { runCeilings: options.runCeilings }),
  });
  const readInput = (): Promise<AnalysisInput> => readAnalysisInput({ request, scope: { sourceId: SOURCE, investigationId: 'inv', mask: false }, viewKeys: [], recorded: record.refs(), roles: options.roles, limits, charge: dispatch.admitRead, signal: dispatch.signal, wideningCut: options.wideningCut });
  let presetsUsed = 0;
  const settings = options.settings ?? { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 };
  const guarded = { ...dispatch, addTool: (tool: HostTool, starter?: Parameters<typeof dispatch.addTool>[1]) => dispatch.addTool(options.wrapTools === undefined ? tool : options.wrapTools(tool), starter) };
  const install = installAnalysisTools({
    dispatch: guarded,
    sourceId: SOURCE,
    analysisRoles: () => options.analysisRoles ?? declared(options.roles),
    settings,
    policy: TEST_POLICY,
    readInput: async (access) => {
      const preset = options.presets?.[presetsUsed++] ?? options.preset;
      const input = preset ?? (await readAnalysisInput({ request, scope: { sourceId: SOURCE, investigationId: 'inv', mask: false }, viewKeys: [...(options.viewKeys ?? [])], recorded: access.recorded, roles: access.roles, limits, charge: access.charge, release: access.release, signal: access.signal, tool: access.tool, wideningCut: options.wideningCut }));
      inputs.push(input);
      options.afterInput?.();
      return input;
    },
    record,
    coverage,
    roles: { actorRole: NODE_ROLES.actor, identifierRole: NODE_ROLES.identifier, linkRole: EDGE_ROLE },
    runner: options.runner ?? runnerFor(settings),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.onCollision === undefined ? {} : { onCollision: options.onCollision }),
  });
  const { tools } = install;
  const call = async (name: string, args: Record<string, unknown>): Promise<{ readonly text: string; readonly result: Record<string, unknown> }> => {
    const text = await dispatch.dispatch({ callId: `call-${counter}`, name, args }, control());
    const [first = ''] = text.split('\n');
    return { text, result: first.startsWith('{') ? (JSON.parse(first) as Record<string, unknown>) : {} };
  };
  return { dispatch, tools, installed: install.installed, record, events, reads, scopes, inputs, coverage, input: readInput, call };
}

/** A synthetic graph of `size` nodes of one type and `links` links of one type between them, from a fixed sequence: the same graph every time, nothing committed. */
export function heavyGraph(entityType: string, linkType: string, size: number, links: number, properties: (index: number) => GraphProperty[] = () => []): { readonly nodes: GraphNode[]; readonly edges: GraphEdge[] } {
  const nodes = Array.from({ length: size }, (_, index) => node(entityType, `h${index}`));
  let state = 12345;
  const next = (): number => (state = (state * 1103515245 + 12345) % 2147483648);
  const edges = Array.from({ length: links }, (_, index) => link(linkType, nodes[next() % size] as GraphNode, nodes[next() % size] as GraphNode, `k${index}`, properties(index)));
  return { nodes, edges };
}
