import { MAX_STABLE_ID_BYTES, type GraphEdge, type GraphNode, type GraphProperty, type UnreferencedHit } from '@neburyx/contracts';
import { canonicalJson } from './cursor/binding.js';
import { isAggregateSample, type NormalizedAggregateSample } from './normalize/aggregate.js';
import { isNormalizedItem, type Normalized } from './normalize/index.js';
import { FULL_MASK } from './redact/mask.js';
import type { CursorPosition } from './cursor/codec.js';
import type { Item, Template } from './types.js';

const utf8Bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/** The bytes a value takes in a result: the UTF-8 length of a text or a mask, and of its compact JSON for any other value (a number or a date read as text included). */
function bytesOf(property: GraphProperty): number {
  return utf8Bytes((property.masked || property.dataClass === 'text') && typeof property.value === 'string' ? property.value : canonicalJson(property.value));
}

/** The longest start of a text that takes at most `limit` UTF-8 bytes, cut between code points, so a surrogate pair is never split (a character of several code points may be). */
export function cutText(text: string, limit: number): string {
  let bytes = 0;
  let end = 0;
  for (const codePoint of text) {
    const size = utf8Bytes(codePoint);
    if (bytes + size > limit) break;
    bytes += size;
    end += codePoint.length;
  }
  return text.slice(0, end);
}

/**
 * The kinds of item a read can return a source value in, and what keeps each to the bound: the bound step cuts or leaves out a value, the identifier rule of the normalizer leaves out an identifier over the
 * fixed identifier cap (never cut, see `fitsIdentifierCap`; it does not follow the value bound), and the cursor check withholds a cursor whose value is over the bound or whose ID is over the cap. The per-read figure of the mapping guide names each kind.
 */
export const READ_KINDS = {
  'property values': 'cut',
  titles: 'cut',
  'unreferenced records': 'cut',
  'aggregate-sample members': 'cut',
  'evidence records': 'identifier',
  'links and matches': 'identifier',
  cursor: 'cursor check',
} as const;

export type ReadKind = keyof typeof READ_KINDS;

interface Tally {
  cut: number;
  readonly walked: Set<ReadKind>;
}

function boundProperty(property: GraphProperty, limit: number, tally: Tally): GraphProperty {
  if (property.value === undefined || bytesOf(property) <= limit) return property;
  // a mask is made from the whole value and shows no part of it; a long one (a name of many words) becomes the full mask, which the minimum of the bound always fits
  if (property.masked) return { ...property, value: FULL_MASK };
  tally.cut += 1;
  if (property.dataClass === 'text' && typeof property.value === 'string') return { ...property, value: cutText(property.value, limit), truncated: { limit } };
  // part of a number, a date, a point or a list would read as another value, so it is left out whole
  return { key: property.key, dataClass: property.dataClass, masked: property.masked, truncated: { limit } };
}

const isUnchanged = <T>(next: readonly T[], previous: readonly T[]): boolean => next.every((entry, index) => entry === previous[index]);

function boundProperties<T extends readonly GraphProperty[]>(properties: T, limit: number, tally: Tally): T | GraphProperty[] {
  if (properties.length > 0) tally.walked.add('property values');
  const bounded = properties.map((property) => boundProperty(property, limit, tally));
  return isUnchanged(bounded, properties) ? properties : bounded;
}

function boundTitle(title: string, limit: number, tally: Tally): string | undefined {
  tally.walked.add('titles');
  if (utf8Bytes(title) <= limit) return undefined;
  tally.cut += 1;
  return cutText(title, limit);
}

function boundNode(node: GraphNode, limit: number, tally: Tally): GraphNode {
  const properties = boundProperties(node.properties, limit, tally);
  const title = boundTitle(node.display.title, limit, tally);
  if (properties === node.properties && title === undefined) return node;
  return { ...node, ...(title === undefined ? {} : { display: { ...node.display, title, truncated: { limit } } }), properties: [...properties] };
}

function boundEdge(edge: GraphEdge, limit: number, tally: Tally): GraphEdge {
  const properties = boundProperties(edge.properties, limit, tally);
  return properties === edge.properties ? edge : { ...edge, properties: [...properties] };
}

function boundHit(hit: UnreferencedHit, limit: number, tally: Tally): UnreferencedHit {
  tally.walked.add('unreferenced records');
  const properties = boundProperties(hit.properties, limit, tally);
  const title = boundTitle(hit.title, limit, tally);
  if (properties === hit.properties && title === undefined) return hit;
  return { ...hit, ...(title === undefined ? {} : { title, titleTruncated: { limit } }), properties: [...properties] };
}

function boundSample(sample: NormalizedAggregateSample['aggregateSample'], limit: number, tally: Tally): NormalizedAggregateSample['aggregateSample'] {
  if (sample.rows.length > 0) tally.walked.add('aggregate-sample members');
  const rows = sample.rows.map((member) => {
    const properties = boundProperties(member.properties, limit, tally);
    return properties === member.properties ? member : { ...member, properties };
  });
  return isUnchanged(rows, sample.rows) ? sample : { ...sample, rows };
}

function boundResult(result: Item & Normalized, limit: number, tally: Tally): Item {
  const nodes = result.nodes.map((node) => boundNode(node, limit, tally));
  const edges = result.edges.map((edge) => boundEdge(edge, limit, tally));
  const hits: readonly UnreferencedHit[] = Array.isArray(result.unreferenced) ? result.unreferenced : [];
  const unreferenced = hits.map((hit) => boundHit(hit, limit, tally));
  const sample = isAggregateSample(result) ? boundSample(result.aggregateSample, limit, tally) : undefined;
  if (isUnchanged(nodes, result.nodes) && isUnchanged(edges, result.edges) && isUnchanged(unreferenced, hits) && (sample === undefined || (isAggregateSample(result) && sample === result.aggregateSample))) return result;
  return { ...result, nodes, edges, ...(Array.isArray(result.unreferenced) ? { unreferenced } : {}), ...(sample === undefined ? {} : { aggregateSample: sample }) };
}

/**
 * The bound step: each property value (of a node, a relationship, an unreferenced hit or an aggregate-sample member), node title and unreferenced hit title over `limit` bytes is cut (text) or left out (any other
 * value) and labelled with the limit; a masked value is never cut or labelled. Runs after redaction and style, which decide on whole values. `cut` is the number of values and titles labelled, `walked` the kinds of
 * item it met; an item with nothing over the bound is returned as the same object.
 */
export function boundItems(items: readonly Item[], limit: number): { readonly items: readonly Item[]; readonly cut: number; readonly walked: ReadonlySet<ReadKind> } {
  const tally: Tally = { cut: 0, walked: new Set() };
  const bounded = items.map((item) => (isNormalizedItem(item) ? boundResult(item, limit, tally) : item));
  return { items: bounded, cut: tally.cut, walked: tally.walked };
}

/**
 * Whether the fields of a next-page position fit: a field that is the stable ID of an entity (a `referencePositions` one) fits the fixed identifier cap, any other value field fits the value bound; a field that `mapped`
 * holds as a reference token in place of the value is not a value any more.
 */
export function positionFitsBound(template: Pick<Template, 'positionValues' | 'referencePositions'>, position: CursorPosition, mapped: CursorPosition, limit: number): boolean {
  const identifiers = new Set((template.referencePositions ?? []).map((reference) => reference.stableId));
  return (template.positionValues ?? []).every((field) => {
    const value = mapped[field];
    if (typeof value !== 'string' || value !== position[field]) return true;
    return identifiers.has(field) ? utf8Bytes(value) <= MAX_STABLE_ID_BYTES : utf8Bytes(value) <= limit;
  });
}
