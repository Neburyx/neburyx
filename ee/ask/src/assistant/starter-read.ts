import { edgeSchema, nodeSchema, parseToolResult, type PropertyValue, type ToolResult } from '@neburyx-kit/contracts';
import type { Count, EdgeRef, ElementRef, GraphEdge, GraphNode, GraphProperty } from '@neburyx/contracts';
import { listOf, type Listed, type ListedElements } from '../summary/core.js';
import type { TypedRemainder } from '../case-summary/assemble.js';
import type { HostCount } from '@neburyx-kit/grounded-answers';
import { figure, phraseOf, QUALITY_WORDS } from './coverage.js';

type Ok = Extract<ToolResult, { status: 'ok' | 'partial' }>;
type Quality = Count['quality'];

/** What `get_elements` gave, in the product's terms. */
export interface StarterRead {
  readonly kind: 'elements';
  readonly listed: ListedElements;
  readonly notRead: readonly { readonly code: string; readonly count?: { readonly quality: Quality; readonly value?: number; readonly scope?: string } }[];
  readonly partial: boolean;
  /** Relationships read through an intermediary: they name no relationship of the source, so no line lists them. */
  readonly unlisted: number;
}

type Value = PropertyValue;

const propertyOf = (value: Value): GraphProperty => {
  if (value.state === 'masked') return { key: value.key, dataClass: 'unknown', masked: true, maskedBy: 'request' };
  const cut = 'truncated' in value && value.truncated !== undefined ? { truncated: value.truncated } : {};
  if (value.state === 'unavailable') return { key: value.key, dataClass: 'unknown', masked: false, ...cut };
  return { key: value.key, dataClass: value.dataClass, masked: false, value: value.text, ...cut };
};

const valuesOf = (item: unknown): readonly GraphProperty[] => ((item as { values?: readonly Value[] }).values ?? []).map(propertyOf);

const objectOf = (item: unknown): Record<string, unknown> => item as Record<string, unknown>;

/** The product's reference for the library's reference of a relationship, which carries a `form` the product has not. */
function edgeRefOf(ref: Record<string, unknown>): EdgeRef | undefined {
  switch (ref.form) {
    case 'stored': {
      const { form: _form, ...stored } = ref;
      return stored as EdgeRef;
    }
    case 'aggregate':
      return { sourceId: ref.sourceId, aggregate: { type: ref.type, from: ref.from, to: ref.to } } as EdgeRef;
    case 'derived':
      return { sourceId: ref.sourceId, derived: { ruleId: ref.ruleId, from: ref.from, to: ref.to } } as EdgeRef;
    default:
      return undefined;
  }
}

const memberCountOf = (value: unknown): Count => {
  const count = value as { quality: Quality; value?: number; scope?: string; observedAt?: string };
  return { quality: count.quality, ...(count.value === undefined ? {} : { value: count.value }), scope: 'members', ...(count.observedAt === undefined ? {} : { observedAt: count.observedAt }) } as Count;
};

function edgeOf(item: unknown, ref: EdgeRef): GraphEdge {
  const edge = objectOf(item);
  const elementRef = objectOf(edge.ref);
  const base = { ref, from: edge.from as ElementRef, to: edge.to as ElementRef, direction: 'from-to' as const, properties: [...valuesOf(item)], evidenceRefs: [], qualityFlags: [] };
  const times = { ...(typeof edge.observedAt === 'string' ? { observedAt: edge.observedAt } : {}), ...(typeof edge.validFrom === 'string' ? { validFrom: edge.validFrom } : {}), ...(typeof edge.validTo === 'string' ? { validTo: edge.validTo } : {}) };
  if ('aggregate' in ref) return { ...base, ...times, type: ref.aggregate.type, semantics: 'stored', memberCount: memberCountOf(edge.memberCount), ...(typeof edge.observedFirst === 'string' ? { observedFirst: edge.observedFirst } : {}), ...(typeof edge.observedLast === 'string' ? { observedLast: edge.observedLast } : {}) };
  if ('derived' in ref) return { ...base, ...times, type: ref.derived.ruleId, semantics: 'derived', derivation: { ruleId: ref.derived.ruleId, ruleVersion: Number(elementRef.ruleVersion ?? 0), supportingEdgeRefs: [] } };
  return { ...base, ...times, type: ref.type, semantics: 'stored' };
}

/** The elements of a result as the product lists them. A result that is not one of `get_elements` is nothing. */
export function starterReadOf(text: string): StarterRead | undefined {
  let parsed: ReturnType<typeof parseToolResult>;
  try {
    parsed = parseToolResult(JSON.parse(text));
  } catch {
    return undefined;
  }
  if (!parsed.ok || (parsed.value.status !== 'ok' && parsed.value.status !== 'partial')) return undefined;
  const result: Ok = parsed.value;
  const output = result.output as { nodes?: unknown[]; edges?: unknown[] };
  if (!Array.isArray(output.nodes) || !Array.isArray(output.edges)) return undefined;
  const items: Listed[] = [];
  for (const entry of output.nodes) {
    // a node or relationship that does not hold the library's shape is no result: the model is given a sentence, never a part of it
    if (!nodeSchema.safeParse(entry).success) return undefined;
    const ref = objectOf(entry).ref as ElementRef;
    const node: GraphNode = { ref, display: { title: ref.stableId, type: ref.entityType }, properties: [...valuesOf(entry)], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
    items.push({ element: ref, type: ref.entityType, title: ref.stableId, node });
  }
  let unlisted = 0;
  for (const entry of output.edges) {
    if (!edgeSchema.safeParse(entry).success) return undefined;
    const ref = edgeRefOf(objectOf(objectOf(entry).ref));
    if (ref === undefined) {
      unlisted += 1;
      continue;
    }
    const edge = edgeOf(entry, ref);
    items.push({ element: ref, type: edge.type, title: `${edge.type}: ${edge.from.stableId} to ${edge.to.stableId}`, edge });
  }
  const notRead = result.status === 'partial' ? result.omitted.map((entry) => ({ code: entry.code, ...(entry.count === undefined ? {} : { count: entry.count.quality === 'unknown' || !('value' in entry.count) ? { quality: 'unknown' as const, scope: entry.count.scope } : { quality: entry.count.quality as Quality, value: entry.count.value as number, scope: entry.count.scope } }) })) : [];
  return { kind: 'elements', listed: listOf(items), notRead, partial: result.status === 'partial', unlisted };
}

/** The strongest doubt among the counts of what was not read; an omission with no count, or counts of different units, make the whole unknown. */
function remainderOfRead(read: StarterRead): { readonly quality: Quality; readonly value: number } | 'unknown' | undefined {
  if (read.notRead.length === 0) return undefined;
  let value = 0;
  let quality: Quality = 'exact';
  // counts of different units are never added: what they leave out is not one figure
  if (new Set(read.notRead.map((entry) => entry.count?.scope)).size > 1) return 'unknown';
  for (const entry of read.notRead) {
    if (entry.count === undefined || entry.count.quality === 'unknown' || entry.count.value === undefined) return 'unknown';
    value += entry.count.value;
    if (entry.count.quality === 'lowerBound') quality = 'lowerBound';
    else if (entry.count.quality === 'estimated' && quality !== 'lowerBound') quality = 'estimated';
  }
  return { quality, value };
}

/** The finding line of a read: what was shown, and what was not read, each with its quality. */
export function starterFinding(read: StarterRead): string {
  const shown = read.listed.size;
  const rest = remainderOfRead(read);
  const tail = rest === undefined ? ` · ${QUALITY_WORDS.exact}` : rest === 'unknown' ? ` · not yet retrieved: ${QUALITY_WORDS.unknown}` : rest.value === 0 && rest.quality === 'exact' ? ` · ${QUALITY_WORDS.exact}` : ` · ${phraseOf(rest.quality, rest.value)} not yet retrieved · ${QUALITY_WORDS[rest.quality]}`;
  return `${figure(shown)} shown${read.partial ? ' · partial' : ''}${tail}${read.unlisted === 0 ? '' : ` · ${read.unlisted === 1 ? 'one relationship through an intermediary' : 'relationships through an intermediary'} not listed`}`;
}

/** The remainder a read states as typed evidence, and the count entry of a figure that is not exact. */
export function starterRemainder(read: StarterRead, key: string): { readonly remainder?: TypedRemainder; readonly count?: HostCount } {
  const rest = remainderOfRead(read);
  const shown = read.listed.size;
  const retrieved = { quality: 'exact', value: shown, scope: 'page' } as const;
  if (rest === undefined || (rest !== 'unknown' && rest.value === 0 && rest.quality === 'exact')) return { remainder: { coverage: { scope: 'page', retrieved, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 } } };
  if (rest === 'unknown') return { remainder: { coverage: { scope: 'page', retrieved, notRetrieved: { quality: 'unknown', scope: 'not-retrieved' }, uncounted: shown } }, count: { key, label: { quality: 'unknown', scope: 'not-retrieved' } } };
  if (rest.quality === 'exact') return { remainder: { coverage: { scope: 'page', retrieved, notRetrieved: { quality: 'exact', value: rest.value, scope: 'not-retrieved' }, uncounted: 0 } } };
  const phrase = phraseOf(rest.quality, rest.value);
  return { remainder: { coverage: { scope: 'page', retrieved, notRetrieved: { quality: rest.quality, value: rest.value, scope: 'not-retrieved' }, uncounted: 0 }, phrases: { notRetrieved: phrase } }, count: { key, label: { quality: rest.quality, value: rest.value, scope: 'not-retrieved' }, phrase } };
}
