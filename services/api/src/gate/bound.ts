import type { GraphEdge, GraphNode, GraphProperty, UnreferencedHit } from '@neburyx/contracts';
import { canonicalJson } from './cursor/binding.js';
import { isNormalizedItem, type Normalized } from './normalize/index.js';
import { FULL_MASK } from './redact/mask.js';
import type { Item } from './types.js';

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

/** A tally of the values and titles the step cut or left out. */
interface Tally {
  cut: number;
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

function boundProperties(properties: GraphProperty[], limit: number, tally: Tally): GraphProperty[] {
  const bounded = properties.map((property) => boundProperty(property, limit, tally));
  return isUnchanged(bounded, properties) ? properties : bounded;
}

function boundTitle(title: string, limit: number, tally: Tally): string | undefined {
  if (utf8Bytes(title) <= limit) return undefined;
  tally.cut += 1;
  return cutText(title, limit);
}

function boundNode(node: GraphNode, limit: number, tally: Tally): GraphNode {
  const properties = boundProperties(node.properties, limit, tally);
  const title = boundTitle(node.display.title, limit, tally);
  if (properties === node.properties && title === undefined) return node;
  return { ...node, ...(title === undefined ? {} : { display: { ...node.display, title, truncated: { limit } } }), properties };
}

function boundEdge(edge: GraphEdge, limit: number, tally: Tally): GraphEdge {
  const properties = boundProperties(edge.properties, limit, tally);
  return properties === edge.properties ? edge : { ...edge, properties };
}

function boundHit(hit: UnreferencedHit, limit: number, tally: Tally): UnreferencedHit {
  const properties = boundProperties(hit.properties, limit, tally);
  const title = boundTitle(hit.title, limit, tally);
  if (properties === hit.properties && title === undefined) return hit;
  return { ...hit, ...(title === undefined ? {} : { title, titleTruncated: { limit } }), properties };
}

function boundResult(result: Item & Normalized, limit: number, tally: Tally): Item {
  const nodes = result.nodes.map((node) => boundNode(node, limit, tally));
  const edges = result.edges.map((edge) => boundEdge(edge, limit, tally));
  // an item with nodes and edges need not list unreferenced hits
  const hits: readonly UnreferencedHit[] = Array.isArray(result.unreferenced) ? result.unreferenced : [];
  const unreferenced = hits.map((hit) => boundHit(hit, limit, tally));
  if (isUnchanged(nodes, result.nodes) && isUnchanged(edges, result.edges) && isUnchanged(unreferenced, hits)) return result;
  return { ...result, nodes, edges, ...(Array.isArray(result.unreferenced) ? { unreferenced } : {}) };
}

/**
 * The bound step: each property value, node title and unreferenced hit title over `limit` bytes is cut (text) or left out (any other value) and labelled with the limit; a masked value is never cut or labelled.
 * Runs after redaction and style, which decide on whole values. `cut` is the number of values and titles labelled; an item with nothing over the bound is returned as the same object.
 */
export function boundItems(items: readonly Item[], limit: number): { readonly items: readonly Item[]; readonly cut: number } {
  const tally: Tally = { cut: 0 };
  const bounded = items.map((item) => (isNormalizedItem(item) ? boundResult(item, limit, tally) : item));
  return { items: bounded, cut: tally.cut };
}
