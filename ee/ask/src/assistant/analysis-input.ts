import { ASSISTANT_VIEW_KEYS_MAX, MAX_READ_REFS, STOP_LISTED_FLAG, combineCoverage, readViewKeys, type Count, type ElementRefs, type ExtensionRequest, type GraphEdge, type GraphNode, type SummaryReading, isAccessChanged, rethrowRulesFailure } from '@neburyx/contracts';
import type { CountLabel } from '@neburyx-kit/contracts';
import { authorizeStepElements, gateCodeOf, type AnalysisRetrieval, type AnalysisToolName } from '@neburyx/ee-assistant-agent';
import { buildProjection, type ProjectionInput, type ProjectionOutcome } from './projection/build.js';
import type { ProjectionRoles } from './projection/roles.js';

export type AnalysisInput =
  | { readonly status: 'ok'; readonly projection: Extract<ProjectionOutcome, { status: 'ok' }>['projection']; readonly report: Extract<ProjectionOutcome, { status: 'ok' }>['report'] & { readonly stopListedIdentifiers?: CountLabel }; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'empty'; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'stopped'; readonly reason: 'budget' | 'cancelled'; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'refused'; readonly code: 'limit-elements' | 'limit-edges'; readonly counts: Extract<ProjectionOutcome, { code: 'over-limit' }>['counts']; readonly retrieval: AnalysisRetrieval }
  | { readonly status: 'failed'; readonly code: 'unexpected-error' | 'not-readable' | 'view-keys'; readonly retrieval?: AnalysisRetrieval };

export interface AnalysisInputOptions {
  readonly request: ExtensionRequest;
  readonly scope: { readonly sourceId: string; readonly investigationId?: string; readonly mask: boolean };
  /** The keys of the elements in the current view. */
  readonly viewKeys: readonly string[];
  /** The references of the elements earlier registered reads of the same turn returned, kept by the host's read record. */
  readonly recorded?: ElementRefs;
  readonly roles: ProjectionRoles;
  /** The runner's effective element and edge limits. */
  readonly limits: { readonly maxElements: number; readonly maxEdges: number };
  /** Called before each gate call to charge it to the turn's and the run's read ceilings; false stops the reads, and what was not asked for is counted as unread. */
  readonly charge: () => boolean;
  /** Called after each call that was charged, when its read ended, so the slot the charge held is free again. */
  readonly release?: () => void;
  /** The request's signal together with the turn's deadline. */
  readonly signal?: AbortSignal;
  /** The tool the input is for: `shared_identifiers` leaves out the identifier nodes the gate marked on the mapping's stop list, and the links that end at them. */
  readonly tool?: AnalysisToolName;
  /** Told of a failure no code names, so the operator can find it: where it failed and the error's kind, or the projection's issues by path and code. Never a message, a value or a key. */
  readonly onFault?: (fault: AnalysisInputFault) => void;
  /** True when the run has shown the entities it read have no relationship (its widening read every relationship type of theirs to the end and counted none exactly): an input of entities and no relationship is then exactly that, not a read that missed them. */
  readonly relationshipsKnownNone?: boolean;
  /** True when the run's widening, which chose what this input reads, stopped at its budget or read only part of what it asked for: the input is then a lower bound, and every count of it says so. */
  readonly wideningCut?: boolean;
}

/** A failure of the input that no code names, as its fault hook is told of it: value-free. */
type AnalysisInputFault = { readonly at: 'read'; readonly error: string } | { readonly at: 'projection'; readonly issues: readonly { readonly path: string; readonly code: string }[] };

/** The kind of a thrown value, never its message: an error's name, or the type of anything else. */
const kindOf = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

const KINDS = ['entities', 'edges', 'aggregates', 'derived'] as const;

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

const dedupe = <T>(items: readonly T[]): T[] => {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = canonical(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const emptyRefs = (): ElementRefs => ({ entities: [], edges: [], aggregates: [], derived: [] });

/** The references of the view and of the earlier reads, each kind once. */
function referencesOf(options: AnalysisInputOptions): ElementRefs | undefined {
  const view = options.viewKeys.length === 0 ? { ok: true as const, refs: emptyRefs() } : readViewKeys(options.viewKeys, options.scope.sourceId);
  if (!view.ok) return undefined;
  const recorded = options.recorded ?? emptyRefs();
  return {
    entities: dedupe([...view.refs.entities, ...recorded.entities]),
    edges: dedupe([...view.refs.edges, ...recorded.edges]),
    aggregates: dedupe([...view.refs.aggregates, ...recorded.aggregates]),
    derived: dedupe([...view.refs.derived, ...recorded.derived]),
  };
}

/**
 * What the reads did not retrieve, joined by the shared coverage rule: a relationship between entities of two chunks is in both, so exact counts of two chunks that both have something left give an estimate and never an exact sum. A read that left references out
 * (unread, not resolved, or not exportable) makes an exact count a lower bound, which is what it is, and an estimate stays an estimate; the references never asked for are reported by their own count, never added to this one.
 */
function notRetrievedOf(counts: readonly Count[], incomplete: boolean): CountLabel {
  const joined = combineCoverage(counts);
  if (joined.value === undefined || joined.quality === 'unknown') return { quality: 'unknown', scope: 'not-retrieved' };
  return { quality: joined.quality === 'exact' && incomplete ? 'lowerBound' : joined.quality, value: joined.value, scope: 'not-retrieved' };
}

const MAX_COMBINED_AGGREGATE_REFS = MAX_READ_REFS;

const slice = <T>(items: readonly T[], call: number): T[] => items.slice(call * MAX_READ_REFS, (call + 1) * MAX_READ_REFS);

const sizeOf = (refs: ElementRefs): number => KINDS.reduce((total, kind) => total + refs[kind].length, 0);

/** The calls that read the references: at most `MAX_READ_REFS` entities and stored links in one, and at most that many aggregate and derived references together, as the investigation's reader takes them. */
export function chunksOf(refs: ElementRefs): ElementRefs[] {
  const shapes = [...refs.aggregates.map((ref) => ({ aggregate: ref })), ...refs.derived.map((ref) => ({ derived: ref }))];
  const calls = Math.max(Math.ceil(refs.entities.length / MAX_READ_REFS), Math.ceil(refs.edges.length / MAX_READ_REFS), Math.ceil(shapes.length / MAX_COMBINED_AGGREGATE_REFS));
  return Array.from({ length: calls }, (_, call) => {
    const shaped = shapes.slice(call * MAX_COMBINED_AGGREGATE_REFS, (call + 1) * MAX_COMBINED_AGGREGATE_REFS);
    return { entities: slice(refs.entities, call), edges: slice(refs.edges, call), aggregates: shaped.flatMap((entry) => ('aggregate' in entry ? [entry.aggregate] : [])), derived: shaped.flatMap((entry) => ('derived' in entry ? [entry.derived] : [])) };
  });
}

const keyOfNode = (node: GraphNode): string => canonical(node.ref);

/** The gate references of what one input read returned, for the step's record. */
export const refsOfReading = (reading: SummaryReading): ElementRefs => ({
  entities: reading.nodes.map((node) => node.ref),
  edges: reading.edges.flatMap((edge) => ('stableId' in edge.ref ? [edge.ref] : [])),
  aggregates: reading.edges.flatMap((edge) => ('aggregate' in edge.ref ? [edge.ref] : [])),
  derived: reading.edges.flatMap((edge) => ('derived' in edge.ref ? [edge.ref] : [])),
});

/** Whether a link came back in a call other than one in which an end of it did: the count of what was not retrieved is made for each call alone, so such a link is missing there, and the joined count cannot be trusted. */
function splitAcrossCalls(nodeCalls: ReadonlyMap<string, ReadonlySet<number>>, edgeCalls: ReadonlyMap<string, { readonly edge: GraphEdge; readonly calls: ReadonlySet<number> }>): boolean {
  for (const { edge, calls } of edgeCalls.values()) {
    for (const end of [edge.from, edge.to]) {
      const held = nodeCalls.get(canonical(end));
      if (held !== undefined && [...held].some((call) => !calls.has(call))) return true;
    }
  }
  return false;
}

/** The entities of this source at the ends of the relationships read that no read returned, each once. */
function endsNotRead(sourceId: string, nodes: ReadonlyMap<string, GraphNode>, edges: ReadonlyMap<string, GraphEdge>): ElementRefs {
  const missing = new Map<string, GraphNode['ref']>();
  for (const edge of edges.values()) {
    for (const end of [edge.from, edge.to]) {
      const key = canonical(end);
      if (end.sourceId === sourceId && !nodes.has(key)) missing.set(key, { sourceId: end.sourceId, entityType: end.entityType, stableId: end.stableId });
    }
  }
  return { entities: [...missing.values()], edges: [], aggregates: [], derived: [] };
}

/** For `shared_identifiers`, the input without the identifier nodes the gate marked on the stop list and the links that end at them, as patterns skip them; every other tool keeps the whole input. */
function withoutStopListed(options: Pick<AnalysisInputOptions, 'tool' | 'roles'>, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[]; readonly left: number } {
  if (options.tool !== 'shared_identifiers') return { nodes, edges, left: 0 };
  const identifiers = new Set(options.roles.identifiers.map((role) => role.entityType));
  const left = new Set(nodes.filter((node) => identifiers.has(node.ref.entityType) && node.qualityFlags.includes(STOP_LISTED_FLAG)).map(keyOfNode));
  if (left.size === 0) return { nodes, edges, left: 0 };
  const endsAtLeft = (edge: GraphEdge): boolean => left.has(canonical(edge.from)) || left.has(canonical(edge.to));
  return { nodes: nodes.filter((node) => !left.has(keyOfNode(node))), edges: edges.filter((edge) => !endsAtLeft(edge)), left: left.size };
}

/**
 * Reads, through the gate and the investigation's reader only, the elements the analysis may use: the elements of the current view (at most the turn's view cap) and those earlier registered reads of the turn returned, by reference, in calls the reader takes (`chunksOf`), with the request's mask. What the person
 * may not export is left out by the reader and said so. Each call is charged by `charge` and its slot freed by `release`, so the turn's and the run's read ceilings stop a larger input. Nothing is read that was not named, nothing is kept, and the projection is built from what the gate gave and nothing else; a read that left references out marks the page as stopped.
 * What was not retrieved is counted by the reader for each call alone: when a link came back in another call than an end of it the count is unknown, never summed.
 */
export async function readAnalysisInput(options: AnalysisInputOptions): Promise<AnalysisInput> {
  if (options.viewKeys.length > ASSISTANT_VIEW_KEYS_MAX) return { status: 'failed', code: 'view-keys' };
  const refs = referencesOf(options);
  if (refs === undefined) return { status: 'failed', code: 'view-keys' };
  const { investigationId } = options.scope;
  const reader = options.request.readElements;
  if (investigationId === undefined || reader === undefined) return { status: 'failed', code: 'not-readable' };
  const references = sizeOf(refs);
  // the chunks of the references named, then, once, the chunks of the ends of the relationships they returned that no read returned, so a relationship named alone comes with its ends
  const chunks = [...chunksOf(refs)];
  let endsAsked = false;
  const isAborted = (): boolean => options.signal?.aborted === true;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const nodeCalls = new Map<string, Set<number>>();
  const edgeCalls = new Map<string, { readonly edge: GraphEdge; readonly calls: Set<number> }>();
  const notRetrieved: Count[] = [];
  let uncounted = 0;
  let unresolved = 0;
  let omitted = false;
  let reads = 0;
  let unread = 0;
  let failed = 0;
  let stoppedBy: 'budget' | 'cancelled' | undefined;
  const retrievalOf = (): AnalysisRetrieval => {
    const incomplete = unread > 0 || failed > 0 || unresolved > 0 || omitted;
    const joined = splitAcrossCalls(nodeCalls, edgeCalls) ? ({ quality: 'unknown', scope: 'not-retrieved' } as CountLabel) : notRetrievedOf(notRetrieved, incomplete);
    return { references, reads, nodes: nodes.size, edges: edges.size, unresolved, leftOutForExport: omitted, unread, failed, notRetrieved: joined, uncounted, ...(stoppedBy === undefined ? {} : { stoppedBy }) };
  };
  for (let call = 0; call < chunks.length; call += 1) {
    const chunk = chunks[call] as ElementRefs;
    if (isAborted()) stoppedBy = 'cancelled';
    else if (!options.charge()) stoppedBy = 'budget';
    if (stoppedBy !== undefined) {
      unread += chunks.slice(call).reduce((total, rest) => total + sizeOf(rest), 0);
      break;
    }
    reads += 1;
    const scope = { sourceId: options.scope.sourceId, investigationId, mask: options.scope.mask, ...(options.signal === undefined ? {} : { signal: options.signal }) };
    let reading: SummaryReading;
    try {
      reading = await reader(scope, chunk);
    } catch (error) {
      rethrowRulesFailure(error);
      // an input read under two accesses is no input: the whole turn or run is refused, never answered from the calls before
      if (gateCodeOf(error) !== undefined || isAccessChanged(error)) throw error;
      failed += sizeOf(chunk);
      unread += chunks.slice(call + 1).reduce((total, rest) => total + sizeOf(rest), 0);
      if (isAborted()) return { status: 'stopped', reason: 'cancelled', retrieval: { ...retrievalOf(), stoppedBy: 'cancelled' } };
      options.onFault?.({ at: 'read', error: kindOf(error) });
      return { status: 'failed', code: 'unexpected-error', retrieval: retrievalOf() };
    } finally {
      options.release?.();
    }
    for (const node of reading.nodes) {
      nodes.set(keyOfNode(node), node);
      nodeCalls.set(keyOfNode(node), (nodeCalls.get(keyOfNode(node)) ?? new Set<number>()).add(call));
    }
    for (const edge of reading.edges) {
      const key = canonical(edge.ref);
      edges.set(key, edge);
      const held = edgeCalls.get(key) ?? { edge, calls: new Set<number>() };
      held.calls.add(call);
      edgeCalls.set(key, held);
    }
    authorizeStepElements(refsOfReading(reading));
    notRetrieved.push(reading.notRetrieved);
    uncounted += reading.uncounted;
    unresolved += reading.unresolved;
    omitted ||= reading.omitted;
    if (call === chunks.length - 1 && !endsAsked) {
      endsAsked = true;
      chunks.push(...chunksOf(endsNotRead(options.scope.sourceId, nodes, edges)));
    }
  }
  // the run's fact holds only for an input whose reads returned no relationship
  const knownNone = options.relationshipsKnownNone === true && edges.size === 0;
  const retrieval = { ...retrievalOf(), ...(knownNone ? { relationshipsKnownNone: true as const } : {}), ...(options.wideningCut === true ? { wideningCut: true as const } : {}) };
  const incomplete = unread > 0 || unresolved > 0 || omitted;
  if (nodes.size === 0 && edges.size === 0) return stoppedBy !== undefined ? { status: 'stopped', reason: stoppedBy, retrieval } : { status: 'empty', retrieval };
  const kept = withoutStopListed(options, [...nodes.values()], [...edges.values()]);
  const input: ProjectionInput = {
    nodes: kept.nodes,
    edges: kept.edges,
    roles: options.roles,
    read: { scope: 'input', notRetrieved: retrieval.notRetrieved, uncounted },
    limits: options.limits,
    pageStopped: incomplete,
    ...(knownNone ? { relationshipsKnownNone: true } : {}),
  };
  const built = buildProjection({ sourceId: options.scope.sourceId }, input);
  // every identifier read was checked by the gate; one never read was not, so the count is a lower bound when the reads were not complete
  const stopListed: CountLabel | undefined = kept.left === 0 ? undefined : { quality: incomplete ? 'lowerBound' : 'exact', value: kept.left, scope: 'input' };
  if (built.status === 'ok') return { status: 'ok', projection: built.projection, report: { ...built.report, ...(stopListed === undefined ? {} : { stopListedIdentifiers: stopListed }) }, retrieval };
  if (built.code === 'over-limit') return { status: 'refused', code: built.counts.nodes.quality !== 'unknown' && built.counts.nodes.value !== undefined && built.counts.nodes.value > built.counts.maxElements ? 'limit-elements' : 'limit-edges', counts: built.counts, retrieval };
  options.onFault?.({ at: 'projection', issues: built.issues });
  return { status: 'failed', code: 'unexpected-error', retrieval };
}
