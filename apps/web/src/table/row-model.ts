import { latestObservedOf, ORIGIN_WORDS, relationshipOriginText, tableEntityKey, type GraphEdge, type GraphNode, type SourceProfile } from '@neburyx/contracts';
import { entityLook } from '../canvas/entity-look.js';
import { isNotReadEdge, isNotReadNode, isUnmappedEdge, isUnmappedNode } from '../draft/unmapped.js';
import { UNAVAILABLE } from '../inspector/copy.js';
import { cutOf, cutText } from '../cut/cut-label.js';
import { propertyText, propertyView } from '../inspector/property-text.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { observedInterval } from '../state/time-window.js';
import { TABLE_COPY } from './copy.js';

export interface CellValue {
  readonly text: string;
  readonly masked: boolean;
  /** Set when the gate cut the text (or left the value out): the limit the read held. */
  readonly cut?: { readonly limit: number } | undefined;
  /** Set when a non-text value was left out and no text stands for it. */
  readonly leftOut?: true | undefined;
}

export interface EntityRow {
  readonly key: string;
  readonly title: CellValue;
  readonly typeName: string;
  readonly keyValues: readonly CellValue[];
  readonly lastObserved: number | undefined;
}

const PLACEHOLDER = /\{([^{}]*)\}/g;

/**
 * The gate flags a title its mask built (`display.masked`). Without the flag (an old answer, or a title the mask did not build) this repeats the gate's rule: it holds a mask when a property its template names was masked. A title that fell back to the type and
 * the stable ID, because a value was missing, holds one only for a keyed type whose stable ID was masked.
 */
function titleMasked(node: GraphNode, type: SourceProfile['entityTypes'][number]): boolean {
  // the gate says it when the mask built the title; an element without the flag (an old answer, or a title the mask did not build) is read by the rule below
  if (node.display.masked === true) return true;
  const masked = (name: string | undefined): boolean => node.properties.some((property) => property.key === name && property.masked);
  if (node.qualityFlags.includes('title-incomplete')) return type.keyed && masked(type.stableIdProperty);
  return [...type.title.matchAll(PLACEHOLDER)].some(([, name]) => masked(name));
}

/** The title of an entity as the canvas names it. */
function titleOf(node: GraphNode, profile: SourceProfile | undefined): CellValue {
  if (isUnmappedNode(node) || isNotReadNode(node)) return { text: entityLook(node, profile).line1, masked: false };
  const type = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType);
  const masked = type !== undefined && titleMasked(node, type);
  // a cut title is a start, not a title: it ends in "…", carries the label, and is never sorted or filtered as a whole one
  if (!masked && cutOf(node.display) !== undefined && node.display.title !== '') return { text: cutText(node.display.title), masked, cut: cutOf(node.display) };
  return { text: node.display.title, masked };
}

function rowOf(node: GraphNode, profile: SourceProfile | undefined, lastObserved: number | undefined): EntityRow {
  const key = elementKey(node.ref);
  if (isUnmappedNode(node) || isNotReadNode(node)) {
    return { key, title: titleOf(node, profile), typeName: entityLook(node, profile).line2, keyValues: [], lastObserved };
  }
  const type = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType);
  const keyValues = (type?.keyProperties ?? []).map((name): CellValue => {
    const property = node.properties.find((candidate) => candidate.key === name);
    if (property === undefined) return { text: UNAVAILABLE, masked: false };
    const view = propertyView(property);
    if (view.kind === 'cut') return { text: view.text, masked: false, cut: view.cut };
    if (view.kind === 'left-out') return { text: '', masked: false, cut: view.cut, leftOut: true };
    return { text: propertyText(property), masked: property.masked };
  });
  return { key, title: titleOf(node, profile), typeName: type?.displayName ?? node.ref.entityType, keyValues, lastObserved };
}

/** One row for each entity of `shown`, in its order; times come from every loaded relationship, shown or not. */
export function entityRows(shown: readonly GraphNode[], loaded: readonly GraphEdge[], profile: SourceProfile | undefined): readonly EntityRow[] {
  const latest = latestObservedOf(loaded);
  return shown.map((node) => rowOf(node, profile, latest.get(tableEntityKey(node.ref))));
}

export interface RelationshipRow {
  readonly key: string;
  readonly name: string;
  readonly from: CellValue;
  readonly to: CellValue;
  /** The items the two ends are, so that either can be found among the entities. */
  readonly fromKey: string;
  readonly toKey: string;
  readonly origin: string;
  readonly lastObserved: number | undefined;
}

function nameAndOrigin(edge: GraphEdge): { readonly name: string; readonly origin: string } {
  if (isNotReadEdge(edge)) return { name: TABLE_COPY.savedRelationship, origin: ORIGIN_WORDS.notStated };
  if (isUnmappedEdge(edge)) return { name: TABLE_COPY.unmappedRelationship, origin: ORIGIN_WORDS.notStated };
  return { name: edge.type, origin: relationshipOriginText(edge) };
}

/** One row for each relationship of `drawn`, in its order; both ends of each are among `shown`. */
export function relationshipRows(drawn: readonly GraphEdge[], shown: readonly GraphNode[], profile: SourceProfile | undefined): readonly RelationshipRow[] {
  const nodes = new Map(shown.map((node) => [elementKey(node.ref), node]));
  const endOf = (ref: GraphEdge['from'], key: string): CellValue => {
    const node = nodes.get(key);
    return node === undefined ? { text: ref.stableId, masked: false } : titleOf(node, profile);
  };
  return drawn.map((edge) => {
    const fromKey = elementKey(edge.from);
    const toKey = elementKey(edge.to);
    return { key: edgeKey(edge.ref), ...nameAndOrigin(edge), from: endOf(edge.from, fromKey), to: endOf(edge.to, toKey), fromKey, toKey, lastObserved: observedInterval(edge)?.[1] };
  });
}

/** The rows of the relationships that have the entity at an end, in their order; one that joins it to itself is one row. */
export function relationshipsOf(rows: readonly RelationshipRow[], entity: string): readonly RelationshipRow[] {
  return rows.filter((row) => row.fromKey === entity || row.toKey === entity);
}
