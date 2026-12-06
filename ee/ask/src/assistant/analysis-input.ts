import { ASSISTANT_VIEW_KEYS_MAX, MAX_READ_REFS, combineCoverage, readViewKeys, type Count, type ElementRefs, type ExtensionRequest, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import type { CountLabel } from '@neburyx-kit/contracts';
import type { AnalysisRetrieval } from '@neburyx/ee-assistant-agent';
import { buildProjection, type ProjectionInput, type ProjectionOutcome } from './projection/build.js';
import type { ProjectionRoles } from './projection/roles.js';

export type AnalysisInput =
  | { readonly status: 'ok'; readonly projection: Extract<ProjectionOutcome, { status: 'ok' }>['projection']; readonly report: Extract<ProjectionOutcome, { status: 'ok' }>['report']; readonly retrieval: AnalysisRetrieval }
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
  /** The request's signal together with the turn's deadline. */
  readonly signal?: AbortSignal;
}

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

const slice = <T>(items: readonly T[], call: number): T[] => items.slice(call * MAX_READ_REFS, (call + 1) * MAX_READ_REFS);

/**
 * Reads, through the gate and the investigation's reader only, the elements the analysis may use: the elements of the current view (at most the turn's view cap) and those earlier registered reads of the turn returned, by reference, in calls of at most `MAX_READ_REFS` of each kind, with the request's mask. What the person
 * may not export is left out by the reader and said so. Each call is charged by `charge`, so the turn's and the run's read ceilings stop a larger input. Nothing is read that was not named, nothing is kept, and the projection is built from what the gate gave and nothing else; a read that left references out marks the page as stopped.
 */
export async function readAnalysisInput(options: AnalysisInputOptions): Promise<AnalysisInput> {
  if (options.viewKeys.length > ASSISTANT_VIEW_KEYS_MAX) return { status: 'failed', code: 'view-keys' };
  const refs = referencesOf(options);
  if (refs === undefined) return { status: 'failed', code: 'view-keys' };
  const { investigationId } = options.scope;
  const reader = options.request.readElements;
  if (investigationId === undefined || reader === undefined) return { status: 'failed', code: 'not-readable' };
  const references = KINDS.reduce((total, kind) => total + refs[kind].length, 0);
  const calls = Math.max(0, ...KINDS.map((kind) => Math.ceil(refs[kind].length / MAX_READ_REFS)));
  const isAborted = (): boolean => options.signal?.aborted === true;
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const notRetrieved: Count[] = [];
  let uncounted = 0;
  let unresolved = 0;
  let omitted = false;
  let reads = 0;
  let unread = 0;
  let stoppedBy: 'budget' | 'cancelled' | undefined;
  for (let call = 0; call < calls; call += 1) {
    const chunk: ElementRefs = { entities: slice(refs.entities, call), edges: slice(refs.edges, call), aggregates: slice(refs.aggregates, call), derived: slice(refs.derived, call) };
    if (isAborted()) stoppedBy = 'cancelled';
    else if (!options.charge()) stoppedBy = 'budget';
    if (stoppedBy !== undefined) {
      unread += KINDS.reduce((total, kind) => total + Math.max(0, refs[kind].length - call * MAX_READ_REFS), 0);
      break;
    }
    reads += 1;
    const scope = { sourceId: options.scope.sourceId, investigationId, mask: options.scope.mask, ...(options.signal === undefined ? {} : { signal: options.signal }) };
    let reading: SummaryReading;
    try {
      reading = await reader(scope, chunk);
    } catch (error) {
      if (isAborted()) throw error;
      if (error instanceof Error && 'code' in error && (error.code === 'AUDIT_UNAVAILABLE' || error.code === 'NOT_FOUND')) throw error;
      return { status: 'failed', code: 'unexpected-error' };
    }
    for (const node of reading.nodes) nodes.set(canonical(node.ref), node);
    for (const edge of reading.edges) edges.set(canonical(edge.ref), edge);
    notRetrieved.push(reading.notRetrieved);
    uncounted += reading.uncounted;
    unresolved += reading.unresolved;
    omitted ||= reading.omitted;
  }
  const incomplete = unread > 0 || unresolved > 0 || omitted;
  const retrieval: AnalysisRetrieval = { references, reads, nodes: nodes.size, edges: edges.size, unresolved, leftOutForExport: omitted, unread, notRetrieved: notRetrievedOf(notRetrieved, incomplete), uncounted };
  if (reads === 0 && stoppedBy !== undefined) return { status: 'stopped', reason: stoppedBy, retrieval };
  if (nodes.size === 0 && edges.size === 0) return { status: 'empty', retrieval };
  const input: ProjectionInput = {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    roles: options.roles,
    read: { scope: 'input', notRetrieved: retrieval.notRetrieved, uncounted },
    limits: options.limits,
    pageStopped: incomplete,
  };
  const built = buildProjection({ sourceId: options.scope.sourceId }, input);
  if (built.status === 'ok') return { status: 'ok', projection: built.projection, report: built.report, retrieval };
  if (built.code === 'over-limit') return { status: 'refused', code: built.counts.nodes.quality !== 'unknown' && built.counts.nodes.value !== undefined && built.counts.nodes.value > built.counts.maxElements ? 'limit-elements' : 'limit-edges', counts: built.counts, retrieval };
  return { status: 'failed', code: 'unexpected-error', retrieval };
}
