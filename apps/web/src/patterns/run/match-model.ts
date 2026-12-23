import { formatNumber } from '../../workspace/scope-text.js';
import type { ElementRef, GraphEdge, GraphNode, PatternHop, PatternMatch, PatternRunOk, GraphProperty } from '@neburyx/contracts';
import { edgeKey, elementKey } from '../../state/keys.js';
import { cutOf, cutText } from '../../cut/cut-label.js';
import { RUN_COPY } from './run-copy.js';

export type PathPart = { readonly kind: 'entity'; readonly text: string; readonly gap: boolean; readonly name?: string; readonly id?: string; readonly titleCut?: { readonly limit: number } } | { readonly kind: 'relationship'; readonly text: string; readonly direction: 'out' | 'in' | 'unknown' };

const keyOf = (ref: ElementRef | null): string | undefined => (ref === null ? undefined : elementKey(ref));

/** The path that reached a match, as parts: an entity (a gap kept where it has no usable ID) and the relationship of each hop between. */
export function pathOf(match: PatternMatch, answer: PatternRunOk, mask: boolean, keyed: (entityType: string) => boolean = () => false): readonly PathPart[] {
  const titles = new Map(answer.nodes.flatMap((node) => (node.display.title.trim() === '' ? [] : [[elementKey(node.ref), cutOf(node.display) === undefined ? node.display.title : cutText(node.display.title)] as const])));
  const cuts = new Map(answer.nodes.flatMap((node) => (cutOf(node.display) === undefined || node.display.title.trim() === '' ? [] : [[elementKey(node.ref), cutOf(node.display)] as const])));
  const entity = (ref: ElementRef | null | undefined): PathPart => {
    if (ref === null || ref === undefined) return { kind: 'entity', text: RUN_COPY.gap, gap: true };
    const title = titles.get(elementKey(ref));
    // an ID can be a personal-data value, and the stored ID of a keyed type is a token: neither is the fallback
    const text = title ?? (mask || keyed(ref.entityType) ? RUN_COPY.hiddenEntity : ref.stableId);
    // a title that ends with the entity's ID is drawn as its name and its ID, the ID in the mono face
    const titleCut = cuts.get(elementKey(ref));
    if (titleCut !== undefined) return { kind: 'entity', text, gap: false, titleCut };
    const split = title !== undefined && ref.stableId !== '' && title.length > ref.stableId.length + 1 && title.endsWith(` ${ref.stableId}`);
    return split ? { kind: 'entity', text, gap: false, name: title.slice(0, title.length - ref.stableId.length - 1), id: ref.stableId } : { kind: 'entity', text, gap: false };
  };
  // a hop is kept as the source holds it, so a step that follows a relationship backwards has the node the path arrives at as its from; an end with no usable ID says nothing, and a direction no end settles stays unknown
  const arrivals = match.relationships.map((_, index) => (index < match.through.length ? match.through[index] : match.match));
  const same = (a: ElementRef | null | undefined, b: ElementRef | null | undefined): boolean => a !== null && a !== undefined && b !== null && b !== undefined && elementKey(a) === elementKey(b);
  const directionOf = (hop: PatternHop, origin: ElementRef | null | undefined, arrival: ElementRef | null | undefined): 'out' | 'in' | 'unknown' => {
    if (same(hop.from, origin) || same(hop.to, arrival)) return 'out';
    if (same(hop.from, arrival) || same(hop.to, origin)) return 'in';
    return 'unknown';
  };
  const firstHop = match.relationships[0];
  const startOf = (hop: PatternHop, arrival: ElementRef | null | undefined): ElementRef | null | undefined => {
    if (arrival === null || arrival === undefined) return hop.from ?? hop.to;
    return same(hop.from, arrival) && !same(hop.to, arrival) ? hop.to : hop.from;
  };
  const first = firstHop === undefined ? undefined : startOf(firstHop, arrivals[0]);
  const parts: PathPart[] = [entity(first)];
  let at = first;
  match.relationships.forEach((hop, index) => {
    parts.push({ kind: 'relationship', text: hop.relationshipType ?? RUN_COPY.unusableRelationship, direction: directionOf(hop, at, arrivals[index]) });
    parts.push(entity(arrivals[index]));
    at = arrivals[index];
  });
  return parts;
}

const hopEdges = (hop: PatternHop, edges: readonly GraphEdge[]): readonly GraphEdge[] =>
  edges.filter((edge) => {
    if (hop.relationshipType !== null && edge.type !== hop.relationshipType) return false;
    if (hop.stableId !== undefined && 'stableId' in edge.ref) return edge.ref.stableId === hop.stableId;
    const from = keyOf(hop.from);
    const to = keyOf(hop.to);
    if (from === undefined || to === undefined) return false;
    const edgeFrom = elementKey(edge.from);
    const edgeTo = elementKey(edge.to);
    return (edgeFrom === from && edgeTo === to) || (edgeFrom === to && edgeTo === from);
  });

/** The relationships of the answer that one match was reached by. */
export function edgesOfMatch(match: PatternMatch, answer: PatternRunOk): readonly GraphEdge[] {
  const seen = new Set<string>();
  const found: GraphEdge[] = [];
  for (const edge of match.relationships.flatMap((hop) => hopEdges(hop, answer.edges))) {
    const key = edgeKey(edge.ref);
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(edge);
  }
  return found;
}

/** The entities and relationships of one match, from what the answer holds. */
export function partOf(match: PatternMatch, answer: PatternRunOk): { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[] } {
  const keys = new Set<string>([elementKey(match.match)]);
  for (const ref of match.through) if (ref !== null) keys.add(elementKey(ref));
  for (const hop of match.relationships) {
    for (const ref of [hop.from, hop.to]) if (ref !== null) keys.add(elementKey(ref));
  }
  return { nodes: answer.nodes.filter((node) => keys.has(elementKey(node.ref))), edges: edgesOfMatch(match, answer) };
}

const PERSONAL_CLASSES: ReadonlySet<GraphProperty['dataClass']> = new Set(['name', 'email', 'phone']);

const valueText = (value: unknown): string | undefined => (typeof value === 'string' ? (value.trim() === '' ? undefined : value) : typeof value === 'number' ? formatNumber(value) : typeof value === 'boolean' ? String(value) : undefined);

export interface DetailRow {
  readonly label: string;
  readonly value: string;
  /** The limit when the gate cut the value (or left it out, with `leftOut`). */
  readonly cut?: { readonly limit: number };
  readonly leftOut?: true;
  /** The value is the server's mask, put on by a policy. */
  readonly byPolicy?: true;
}

const isPolicyMasked = (property: GraphProperty): boolean => property.masked && property.maskedBy === 'policy';

/** Whether the answer carries any value a policy masked. */
export const holdsPolicyMask = (answer: PatternRunOk): boolean => [...answer.nodes, ...answer.edges].some((item) => item.properties.some(isPolicyMasked));

/** The rows of the properties the answer carries; a value a policy masked is shown as the server masked it, and any other value that is masked, or a personal-data one (by its class or by the mapping's list for the type) while masking is on, is left out. */
function rowsOfProperties(properties: readonly GraphProperty[], mask: boolean, personal: readonly string[]): readonly DetailRow[] {
  return properties.flatMap((property) => {
    // marked as the policy's mask and not said to be masked: what it holds is not known to be a mask
    if (property.maskedBy === 'policy') {
      if (!property.masked) return [];
      const masked = valueText(property.value);
      return masked === undefined ? [] : [{ label: property.key, value: masked, byPolicy: true as const }];
    }
    if (property.masked || (mask && (PERSONAL_CLASSES.has(property.dataClass) || personal.includes(property.key)))) return [];
    if (property.truncated !== undefined) return property.value === undefined || property.value === null ? [{ label: property.key, value: '', cut: property.truncated, leftOut: true as const }] : typeof property.value === 'string' ? [{ label: property.key, value: cutText(property.value), cut: property.truncated }] : [];
    const value = valueText(property.value);
    return value === undefined ? [] : [{ label: property.key, value }];
  });
}

const MAX_KEY_ROWS = 3;

/**
 * What a match shows besides its path: the key properties of the entity matched, as the mapping names them for its type, at most three, in that order (a type with none shows the first three the answer carries); and, folded away, every
 * other property of the entity and the properties of the relationships that reached it. Nothing is repeated with the entity's name.
 */
export function detailsOf(
  match: PatternMatch,
  answer: PatternRunOk,
  mask: boolean,
  personal: (entityType: string) => readonly string[],
  keyProperties: (entityType: string) => readonly string[],
): { readonly shown: readonly DetailRow[]; readonly more: readonly DetailRow[] } {
  const node = answer.nodes.find((candidate) => elementKey(candidate.ref) === elementKey(match.match));
  const own = node === undefined ? [] : rowsOfProperties(node.properties, mask, personal(node.ref.entityType));
  const keys = node === undefined ? [] : keyProperties(node.ref.entityType);
  const named = keys.flatMap((key) => own.filter((row) => row.label === key)).slice(0, MAX_KEY_ROWS);
  // a type with no key properties, or none of them in the answer (missing, empty or hidden), shows the first rows the answer carries
  const shown = named.length === 0 ? own.slice(0, MAX_KEY_ROWS) : named;
  const relationships = edgesOfMatch(match, answer).flatMap((edge) => rowsOfProperties(edge.properties, mask, []).map((row) => ({ label: `${edge.type} · ${row.label}`, value: row.value, ...(row.cut === undefined ? {} : { cut: row.cut }), ...(row.leftOut === undefined ? {} : { leftOut: row.leftOut }), ...(row.byPolicy === undefined ? {} : { byPolicy: row.byPolicy }) })));
  return { shown, more: [...own.filter((row) => !shown.includes(row)), ...relationships] };
}

/** How many of the matches held show a cut or left-out value: in the title of an entity of the path, or in a row the match shows (its entity's properties and its relationships'), so the count never disagrees with the chips; masked values and personal data hidden by the masking carry no label. Counted from the matches held, so exact for them. */
export function cutMatchCount(
  answer: PatternRunOk,
  mask: boolean,
  personal: (entityType: string) => readonly string[],
  keyProperties: (entityType: string) => readonly string[],
): number {
  const byKey = new Map(answer.nodes.map((node) => [elementKey(node.ref), node] as const));
  const titleCut = (match: PatternMatch): boolean => [match.match, ...match.through].some((ref) => ref !== null && ref !== undefined && cutOf(byKey.get(elementKey(ref))?.display ?? {}) !== undefined);
  const rowCut = (match: PatternMatch): boolean => {
    const { shown, more } = detailsOf(match, answer, mask, personal, keyProperties);
    return [...shown, ...more].some((row) => row.cut !== undefined);
  };
  return answer.matches.filter((match) => titleCut(match) || rowCut(match)).length;
}
