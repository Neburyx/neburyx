import type { AuditEvent, AuditSink, ElementRefs, ExtensionRequest, GraphEdge, GraphNode, GraphProperty, SummaryReading } from '@neburyx/contracts';
import { ANALYSIS_LIMIT_DEFAULTS, createCoverageStore, createHostDispatch, starterAnalysisTools, type AnalysisSettings, type StarterAnalysisTools } from '@neburyx/ee-assistant-agent';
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
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly roles: ProjectionRoles;
  readonly limits?: { readonly maxElements: number; readonly maxEdges: number };
  readonly settings?: AnalysisSettings;
  readonly signal?: AbortSignal;
  readonly clock?: () => number;
}

export interface AnalysisRig {
  readonly dispatch: Pick<ReturnType<typeof createHostDispatch>, 'dispatch' | 'offers'>;
  readonly tools: StarterAnalysisTools;
  readonly events: AuditEvent[];
  readonly reads: ElementRefs[];
  readonly inputs: AnalysisInput[];
  readonly coverage: ReturnType<typeof createCoverageStore>;
  readonly call: (name: string, args: Record<string, unknown>) => Promise<{ readonly text: string; readonly result: Record<string, unknown> }>;
}

/** The analysis tools registered on a real host dispatch over a request whose one reader answers the fixture: what reached the gate, what was recorded and what the model read. */
export function analysisRig(options: RigOptions): AnalysisRig {
  const events: AuditEvent[] = [];
  const reads: ElementRefs[] = [];
  const inputs: AnalysisInput[] = [];
  const sink: AuditSink = { record: async (event) => void events.push(event) };
  const controller = new AbortController();
  const request = {
    principalId: 'p',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 't',
    signal: options.signal ?? controller.signal,
    readElements: async (_scope: unknown, refs: ElementRefs): Promise<SummaryReading> => {
      reads.push(refs);
      return { nodes: [...options.nodes], edges: [...options.edges], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'page' }, uncounted: 0 };
    },
  } as unknown as ExtensionRequest;
  const recorded: ElementRefs = {
    entities: options.nodes.map((entity) => entity.ref),
    edges: options.edges.map((edge) => edge.ref as ElementRefs['edges'][number]),
    aggregates: [],
    derived: [],
  };
  const limits = options.limits ?? { maxElements: ANALYSIS_LIMIT_DEFAULTS.maxElements, maxEdges: ANALYSIS_LIMIT_DEFAULTS.maxEdges };
  const coverage = createCoverageStore(() => sink);
  let counter = 0;
  const dispatch = createHostDispatch({
    request,
    scope: { sourceId: SOURCE, investigationId: 'inv', mask: false },
    durable: () => sink,
    ceilings: { steps: 12, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 },
    limits: { steps: { setting: 'STEPS', max: 12 }, pages: { setting: 'PAGES', max: 20 }, references: { setting: 'REFERENCES', max: 100 }, concurrentReads: { setting: 'CONCURRENT', max: 2 }, hops: { setting: 'HOPS', max: 4 }, rows: { setting: 'ROWS' } },
    newId: () => `id-${(counter += 1)}`,
  });
  const tools: StarterAnalysisTools = starterAnalysisTools({
    settings: options.settings ?? { limits: ANALYSIS_LIMIT_DEFAULTS, maxWorkers: 1 },
    readInput: async () => {
      const input = await readAnalysisInput({ request, scope: { sourceId: SOURCE, investigationId: 'inv', mask: false }, viewKeys: [], recorded, roles: options.roles, limits });
      inputs.push(input);
      return input;
    },
    recordCoverage: coverage.record,
    roles: { actorRole: NODE_ROLES.actor, identifierRole: NODE_ROLES.identifier, linkRole: EDGE_ROLE },
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    signal: options.signal ?? controller.signal,
  });
  for (const tool of Object.values(tools)) dispatch.addTool(tool);
  const call = async (name: string, args: Record<string, unknown>): Promise<{ readonly text: string; readonly result: Record<string, unknown> }> => {
    const text = await dispatch.dispatch({ callId: `call-${counter}`, name, args }, control());
    const [first = ''] = text.split('\n');
    return { text, result: JSON.parse(first) as Record<string, unknown> };
  };
  return { dispatch, tools, events, reads, inputs, coverage, call };
}
