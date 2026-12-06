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
  /** What the result says of the source it saw: the relationships loaded and the ones its loaded entities have beyond, each with its own quality and scope, never added to another count. */
  readonly coverage?: { readonly retrieved: CoverageCount; readonly notRetrieved: CoverageCount; readonly uncounted: number };
  /** Relationships read through an intermediary: they name no relationship of the source, so no line lists them. */
  readonly unlisted: number;
}

type Value = PropertyValue;

/** A count of the result's coverage: its quality and scope always, its value only when it has one. */
interface CoverageCount {
  readonly quality: Quality;
  readonly value?: number;
  readonly scope: string;
}

const coverageCountOf = (count: { readonly quality: Quality; readonly scope: string; readonly value?: number }): CoverageCount => (count.quality === 'unknown' || count.value === undefined ? { quality: 'unknown', scope: count.scope } : { quality: count.quality, value: count.value, scope: count.scope });

const propertyOf = (value: Value): GraphProperty => {
  if (value.state === 'masked') return { key: value.key, dataClass: 'unknown', masked: true, maskedBy: 'request' };
  const cut = 'truncated' in value && value.truncated !== undefined ? { truncated: value.truncated } : {};
  if (value.state === 'unavailable') return { key: value.key, dataClass: 'unknown', masked: false, ...cut };
  return { key: value.key, dataClass: value.dataClass, masked: false, value: value.text, ...cut };
};

const valuesOf = (values: readonly Value[]): readonly GraphProperty[] => values.map(propertyOf);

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

function edgeOf(item: unknown, ref: EdgeRef, values: readonly Value[]): GraphEdge {
  const edge = objectOf(item);
  const elementRef = objectOf(edge.ref);
  const base = { ref, from: edge.from as ElementRef, to: edge.to as ElementRef, direction: 'from-to' as const, properties: [...valuesOf(values)], evidenceRefs: [], qualityFlags: [] };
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
    const checked = nodeSchema.safeParse(entry);
    if (!checked.success) return undefined;
    const { ref } = checked.data;
    // what the read says of the person's rights is nothing: the evidence claims no right to export
    const node: GraphNode = { ref, display: { title: ref.stableId, type: ref.entityType }, properties: [...valuesOf(checked.data.values)], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: false } };
    items.push({ element: ref, type: ref.entityType, title: ref.stableId, node });
  }
  let unlisted = 0;
  for (const entry of output.edges) {
    const checkedEdge = edgeSchema.safeParse(entry);
    if (!checkedEdge.success) return undefined;
    const ref = edgeRefOf(objectOf(objectOf(entry).ref));
    if (ref === undefined) {
      unlisted += 1;
      continue;
    }
    const edge = edgeOf(entry, ref, 'values' in checkedEdge.data ? (checkedEdge.data.values as readonly Value[]) : []);
    items.push({ element: ref, type: edge.type, title: `${edge.type}: ${edge.from.stableId} to ${edge.to.stableId}`, edge });
  }
  const notRead = result.status === 'partial' ? result.omitted.map((entry) => ({ code: entry.code, ...(entry.count === undefined ? {} : { count: entry.count.quality === 'unknown' || !('value' in entry.count) ? { quality: 'unknown' as const, scope: entry.count.scope } : { quality: entry.count.quality as Quality, value: entry.count.value as number, scope: entry.count.scope } }) })) : [];
  return { kind: 'elements', listed: listOf(items), notRead, partial: result.status === 'partial', unlisted, ...(result.coverage === undefined ? {} : { coverage: { retrieved: coverageCountOf(result.coverage.retrieved), notRetrieved: coverageCountOf(result.coverage.notRetrieved), uncounted: result.coverage.uncounted } }) };
}

const codeWords = (code: string): string => code.replaceAll('-', ' ');

/** One count of what the result did not read: its own quality and scope, never added to another. */
interface Omission {
  readonly code: string;
  readonly label: HostCount['label'];
}

const omissionsOf = (read: StarterRead): readonly Omission[] =>
  read.notRead.map((entry) => ({ code: entry.code, label: entry.count === undefined || entry.count.quality === 'unknown' || entry.count.value === undefined ? { quality: 'unknown', scope: entry.count?.scope ?? 'not-retrieved' } : { quality: entry.count.quality, value: entry.count.value, scope: entry.count.scope ?? 'not-retrieved' } }) as Omission);

const figureOf = (label: HostCount['label']): string => (label.quality === 'unknown' || !('value' in label) ? QUALITY_WORDS.unknown : phraseOf(label.quality, label.value));

const coverageWords = (name: string, count: CoverageCount): string => (count.value === undefined ? `${name}: ${QUALITY_WORDS.unknown}` : `${name}: ${phraseOf(count.quality, count.value)} · ${QUALITY_WORDS[count.quality]}`);

/** The coverage of the result as the finding line writes it: relationships retrieved and not yet retrieved, each with its quality, and the entities the remainder could not be counted for. */
const coverageParts = (read: StarterRead): readonly string[] =>
  read.coverage === undefined ? [] : [coverageWords('relationships retrieved', read.coverage.retrieved), coverageWords('relationships not yet retrieved', read.coverage.notRetrieved), ...(read.coverage.uncounted === 0 ? [] : [`${figure(read.coverage.uncounted)} loaded ${read.coverage.uncounted === 1 ? 'entity' : 'entities'} not counted`])];

/** The finding line of a read: the elements it lists, exact, and each omission with its own label. */
export function starterFinding(read: StarterRead): string {
  const omitted = omissionsOf(read).map((entry) => (entry.label.quality === 'unknown' ? `not yet retrieved (${codeWords(entry.code)}): ${QUALITY_WORDS.unknown}` : `${figureOf(entry.label)} not yet retrieved (${codeWords(entry.code)}) · ${QUALITY_WORDS[entry.label.quality]}`));
  return [`${figure(read.listed.size)} shown${read.partial ? ' · partial' : ''} · ${QUALITY_WORDS.exact}`, ...coverageParts(read), ...omitted, ...(read.unlisted === 0 ? [] : [`${read.unlisted === 1 ? 'one relationship through an intermediary' : 'relationships through an intermediary'} not listed`])].join(' · ');
}

const coverageLabels = (read: StarterRead): readonly HostCount['label'][] =>
  read.coverage === undefined ? [] : [read.coverage.retrieved, read.coverage.notRetrieved].map((count) => (count.value === undefined || count.quality === 'unknown' ? { quality: 'unknown' as const, scope: count.scope } : { quality: count.quality, value: count.value, scope: count.scope }));

/** The count entries of the figures the finding line writes, each with the label the line gives it. */
export function starterCounts(read: StarterRead, key: string): readonly HostCount[] {
  return [
    { key, label: { quality: 'exact', value: read.listed.size, scope: 'page' } },
    ...coverageLabels(read).map((label) => ({ key, label, ...(label.quality === 'unknown' || label.quality === 'exact' ? {} : { phrase: figureOf(label) }) })),
    ...(read.coverage === undefined || read.coverage.uncounted === 0 ? [] : [{ key, label: { quality: 'exact' as const, value: read.coverage.uncounted, scope: 'uncounted' } }]),
    ...omissionsOf(read).map((entry) => ({ key, label: entry.label, ...(entry.label.quality === 'unknown' || entry.label.quality === 'exact' ? {} : { phrase: figureOf(entry.label) }) })),
  ];
}
