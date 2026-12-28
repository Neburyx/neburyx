import { MAX_READ_REFS, readViewKeys, rethrowRulesFailure, type ElementRefs, type ExtensionRequest, type GraphNode, type SummaryReading } from '@neburyx/contracts';
import { gateClientOf } from '@neburyx/ee-ai-runtime';

const GATE_CODE = /^[A-Z][A-Z_]{2,40}$/;
const REFERENCE_NOT_RESOLVED = 'This reference is not resolved: it names no element you can read in this investigation.';

export interface ResolvedReference {
  readonly key: string;
  readonly kind: 'entity' | 'relationship';
  /** A masked element is resolved by reference only: none of its values is carried. */
  readonly masked: boolean;
  /** The entity as the gate read it for this request, masked as the request's mask says; only for an entity, and only for the tool that is handed the resolved keys. */
  readonly node?: GraphNode;
}

/** Why a reference was not resolved, in the gate's own words when it gave any; a reference that does not exist, is outside the investigation or may not be read all read the same. */
type ResolutionNote = { readonly code: 'not-resolved'; readonly count: number } | { readonly code: 'gate'; readonly gate: string };

export type Resolution =
  | { readonly status: 'refused'; readonly code: 'too-many-references' }
  | { readonly status: 'resolved' | 'partial' | 'failed'; readonly resolved: readonly ResolvedReference[]; readonly notResolved: number; readonly notes: readonly ResolutionNote[]; readonly reads: number; readonly notRetrieved: SummaryReading['notRetrieved'] | undefined };

export interface ReferenceOptions {
  readonly request: ExtensionRequest;
  readonly scope: { readonly sourceId: string; readonly investigationId: string; readonly mask: boolean };
  readonly keys: readonly string[];
  /** The most references one call may name; the product's limit of a read by references unless the operator lowers it. */
  readonly maxReferences?: number;
  /** The references one gate call reads: at most the product's limit of a read by references. */
  readonly chunk?: number;
  /** Called before each gate call to charge it to the turn's read budget; false ends the resolution with no call. */
  readonly charge?: () => boolean;
  /** Stops the reads when it aborts: the turn's own signal, which also holds its deadline. */
  readonly signal?: AbortSignal;
}

type Entry = { readonly key: string; readonly kind: 'entity' | 'relationship'; readonly identity: string; readonly refs: ElementRefs };

const empty = (): ElementRefs => ({ entities: [], edges: [], aggregates: [], derived: [] });

function merge(into: { entities: ElementRefs['entities']; edges: ElementRefs['edges']; aggregates: ElementRefs['aggregates']; derived: ElementRefs['derived'] }, from: ElementRefs): void {
  into.entities = [...into.entities, ...from.entities];
  into.edges = [...into.edges, ...from.edges];
  into.aggregates = [...into.aggregates, ...from.aggregates];
  into.derived = [...into.derived, ...from.derived];
}

function entryOf(key: string, sourceId: string): Entry | undefined {
  const read = readViewKeys([key], sourceId);
  if (!read.ok) return undefined;
  const [entity] = read.refs.entities;
  const ref = entity ?? read.refs.edges[0] ?? read.refs.aggregates[0] ?? read.refs.derived[0];
  return ref === undefined ? undefined : { key, kind: entity === undefined ? 'relationship' : 'entity', identity: canonical(ref), refs: read.refs };
}

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

const isMasked = (node: SummaryReading['nodes'][number]): boolean => node.properties.length > 0 && node.properties.every((property) => property.masked);

/**
 * Resolves the references a tool's argument names through the gate's investigation-scoped element read: each distinct reference is read once, in calls of at most the gate's chunk, and the tool receives only what the gate resolved
 * with a flag for the masked ones. A reference that does not exist, is outside the investigation or may not be read is one outcome with one wording, so a reference tells nothing about an element the person may not see.
 */
export async function resolveReferences(options: ReferenceOptions): Promise<Resolution> {
  const { request, scope } = options;
  const signal = options.signal ?? request.signal;
  const limit = Math.min(options.maxReferences ?? MAX_READ_REFS, MAX_READ_REFS);
  const chunk = Math.max(1, Math.min(options.chunk ?? MAX_READ_REFS, MAX_READ_REFS));
  if (options.keys.length > limit) return { status: 'refused', code: 'too-many-references' };
  const distinct = [...new Set(options.keys)];
  const entries = distinct.flatMap((key) => entryOf(key, scope.sourceId) ?? []);
  const invalid = distinct.length - entries.length;
  const { readElements } = gateClientOf(request);
  const resolved: ResolvedReference[] = [];
  const notes: ResolutionNote[] = [];
  let notResolved = invalid;
  let reads = 0;
  let notRetrieved: SummaryReading['notRetrieved'] | undefined;
  let status: 'resolved' | 'partial' | 'failed' = 'resolved';
  if (readElements === undefined) {
    return { status: 'failed', resolved: [], notResolved: distinct.length, notes: [{ code: 'gate', gate: 'unavailable' }], reads, notRetrieved };
  }
  for (let start = 0; start < entries.length; start += chunk) {
    const slice = entries.slice(start, start + chunk);
    if (options.charge?.() === false) {
      status = 'partial';
      notResolved += entries.length - start;
      notes.push({ code: 'gate', gate: 'budget' });
      break;
    }
    const refs = { ...empty() };
    for (const entry of slice) merge(refs, entry.refs);
    reads += 1;
    try {
      const reading = await readElements({ investigationId: scope.investigationId, sourceId: scope.sourceId, mask: scope.mask, signal }, refs);
      const nodes = new Map(reading.nodes.map((node) => [canonical(node.ref), node]));
      const edges = new Set(reading.edges.map((edge) => canonical(edge.ref)));
      for (const entry of slice) {
        const node = nodes.get(entry.identity);
        if (node !== undefined) resolved.push({ key: entry.key, kind: 'entity', masked: isMasked(node), node });
        else if (edges.has(entry.identity)) resolved.push({ key: entry.key, kind: 'relationship', masked: false });
        else notResolved += 1;
      }
      if (reading.omitted) status = 'partial';
      notRetrieved = reading.notRetrieved;
    } catch (error) {
      if (signal.aborted) throw error;
      rethrowRulesFailure(error);
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && GATE_CODE.test(error.code) ? error.code : 'unavailable';
      status = resolved.length === 0 ? 'failed' : 'partial';
      notResolved += entries.length - start;
      if (code !== 'NOT_FOUND') notes.push({ code: 'gate', gate: code });
      break;
    }
  }
  if (notResolved > 0) {
    notes.unshift({ code: 'not-resolved', count: notResolved });
    if (status === 'resolved') status = resolved.length === 0 ? 'failed' : 'partial';
  }
  return { status, resolved, notResolved, notes, reads, notRetrieved };
}
