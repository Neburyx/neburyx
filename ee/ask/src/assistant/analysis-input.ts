import { MAX_READ_REFS, readViewKeys, type Count, type ElementRefs, type ExtensionRequest, type GraphEdge, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import type { CountLabel } from '@neburyx-kit/contracts';
import { buildProjection, type ProjectionInput, type ProjectionOutcome } from './projection/build.js';
import type { ProjectionRoles } from './projection/roles.js';

/** What the gate returned for the references of one analysis, and what it did not: the counts the host's sentence and the step event name, never a value. */
interface Retrieval {
  /** The references asked for, after repeats were removed. */
  readonly references: number;
  /** The gate calls made. */
  readonly reads: number;
  readonly nodes: number;
  readonly edges: number;
  /** References the gate did not resolve (gone, not mapped, or not readable by the person), counted once whatever the cause. */
  readonly unresolved: number;
  /** True when the gate left out elements the person may not export. */
  readonly leftOutForExport: boolean;
  /** References never asked for because a ceiling stopped the reads, a lower bound of what was left unread. */
  readonly unread: number;
  readonly notRetrieved: CountLabel;
  readonly uncounted: number;
}

export type AnalysisInput =
  | { readonly status: 'ok'; readonly projection: Extract<ProjectionOutcome, { status: 'ok' }>['projection']; readonly report: Extract<ProjectionOutcome, { status: 'ok' }>['report']; readonly retrieval: Retrieval }
  | { readonly status: 'empty'; readonly retrieval: Retrieval }
  | { readonly status: 'refused'; readonly code: 'limit-elements' | 'limit-edges'; readonly counts: Extract<ProjectionOutcome, { code: 'over-limit' }>['counts']; readonly retrieval: Retrieval }
  | { readonly status: 'failed'; readonly code: 'unexpected-error' | 'not-readable' | 'view-keys'; readonly retrieval?: Retrieval };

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
  /** Called before each gate call to charge it to the turn's read ceilings; false stops the reads, and what was not asked for is counted. */
  readonly charge?: () => boolean;
  readonly signal?: AbortSignal;
}

const KINDS = ['entities', 'edges', 'aggregates', 'derived'] as const;
const WEAKNESS: Record<CountLabel['quality'], number> = { exact: 0, lowerBound: 1, estimated: 2, unknown: 3 };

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

/** The sum of the counts the calls gave, as weak as the weakest: an unknown count makes the sum unknown and no number is made up. */
function sumOf(counts: readonly Count[], unread: number): CountLabel {
  let quality: CountLabel['quality'] = unread > 0 ? 'lowerBound' : 'exact';
  let total = unread;
  for (const count of counts) {
    if (count.quality === 'unknown' || count.value === undefined) return { quality: 'unknown', scope: 'not-retrieved' };
    if (WEAKNESS[count.quality] > WEAKNESS[quality]) quality = count.quality;
    total += count.value;
  }
  return quality === 'estimated' ? { quality: 'lowerBound', value: total, scope: 'not-retrieved' } : { quality, value: total, scope: 'not-retrieved' };
}

const slice = <T>(items: readonly T[], call: number): T[] => items.slice(call * MAX_READ_REFS, (call + 1) * MAX_READ_REFS);

/**
 * Reads, through the gate, the elements the analysis may use: the elements of the current view and those earlier registered reads of the turn returned, by reference, in calls of at most `MAX_READ_REFS` of each kind, with the request's mask. What the person
 * may not export is left out by the reader and said so. Each call is charged by `charge`, so the turn's read ceilings stop a larger input. Nothing is read that was not named, nothing is kept, and the projection is built from what the gate gave and nothing else.
 */
export async function readAnalysisInput(options: AnalysisInputOptions): Promise<AnalysisInput> {
  const refs = referencesOf(options);
  if (refs === undefined) return { status: 'failed', code: 'view-keys' };
  const reader = options.scope.investigationId === undefined ? undefined : options.request.readElements;
  const sourceReader = options.scope.investigationId === undefined ? options.request.readSourceElements : undefined;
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
  for (let call = 0; call < calls; call += 1) {
    const chunk: ElementRefs = { entities: slice(refs.entities, call), edges: slice(refs.edges, call), aggregates: slice(refs.aggregates, call), derived: slice(refs.derived, call) };
    if (isAborted() || (options.charge !== undefined && !options.charge())) {
      unread += KINDS.reduce((total, kind) => total + Math.max(0, refs[kind].length - call * MAX_READ_REFS), 0);
      break;
    }
    reads += 1;
    const scope = { sourceId: options.scope.sourceId, mask: options.scope.mask, ...(options.signal === undefined ? {} : { signal: options.signal }) };
    let reading: SummaryReading;
    try {
      if (reader !== undefined && options.scope.investigationId !== undefined) reading = await reader({ ...scope, investigationId: options.scope.investigationId }, chunk);
      else if (sourceReader !== undefined) reading = await sourceReader(scope, chunk);
      else return { status: 'failed', code: 'not-readable' };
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
  const retrieval: Retrieval = { references, reads, nodes: nodes.size, edges: edges.size, unresolved, leftOutForExport: omitted, unread, notRetrieved: sumOf(notRetrieved, unread), uncounted };
  if (nodes.size === 0 && edges.size === 0) return { status: 'empty', retrieval };
  const input: ProjectionInput = {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    roles: options.roles,
    read: { scope: 'input', notRetrieved: retrieval.notRetrieved, uncounted },
    limits: options.limits,
  };
  const built = buildProjection({ sourceId: options.scope.sourceId }, input);
  if (built.status === 'ok') return { status: 'ok', projection: built.projection, report: built.report, retrieval };
  if (built.code === 'over-limit') return { status: 'refused', code: built.counts.nodes.quality !== 'unknown' && built.counts.nodes.value !== undefined && built.counts.nodes.value > built.counts.maxElements ? 'limit-elements' : 'limit-edges', counts: built.counts, retrieval };
  return { status: 'failed', code: 'unexpected-error', retrieval };
}
