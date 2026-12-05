import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { cutText, titleCutLabel } from '../cut/cut-label.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { partitionEdges, type LoadedGraph } from '../state/loaded-graph.js';
import { isNotReadEdge, isNotReadNode, isUnmappedEdge, isUnmappedNode, NO_LONGER_MAPPED, SAVED_LAYOUT_NOT_READ, UNMAPPED_TITLE } from '../draft/unmapped.js';
import { relationshipParts } from './relationship-look.js';
import { STYLE_TIP_LABEL } from './entity-look.js';
import { styleLookOf } from './style-look.js';

/**
 * The elements the walk visits: the drawn entities in their loaded order, then the drawn relationships in theirs, then the aggregate nodes in the order the scene gives them. What a collapsed group keeps off the drawing is visited once, as its stand-in, in the place of the first of it.
 */
export function walkOrder(graph: LoadedGraph, sceneItems: readonly string[] = [], standIns: ReadonlyMap<string, string> = new Map()): readonly string[] {
  const items = [...graph.nodes.map((node) => elementKey(node.ref)), ...partitionEdges(graph).drawable.map((edge) => edgeKey(edge.ref)), ...sceneItems];
  return [...new Set(items.map((key) => standIns.get(key) ?? key))];
}

/** The element a step from `at` lands on, wrapping at the ends; from no element (or one that is not in the order) a step forward lands on the first and a step back on the last. */
export function stepWalk(order: readonly string[], at: string | undefined, direction: 1 | -1): string | undefined {
  if (order.length === 0) return undefined;
  const index = at === undefined ? -1 : order.indexOf(at);
  if (index === -1) return direction === 1 ? order[0] : order[order.length - 1];
  return order[(index + direction + order.length) % order.length];
}

/** A title the gate cut is spoken as the start it is, with its label, never as a whole title. */
const spokenTitle = (node: GraphNode): string => (node.display.truncated === undefined ? node.display.title : `${cutText(node.display.title)}, ${titleCutLabel(node.display.truncated).toLowerCase()}`);

/** What a screen reader is told when the walk reaches an element: an entity by its title and its type's display name, and "pinned" when it is; a relationship by its label as the canvas reads it and its two ends. */
export function describeWalked(graph: LoadedGraph, profile: SourceProfile | undefined, pins: ReadonlySet<string>, key: string, spoken: ReadonlyMap<string, string> = new Map()): string | undefined {
  const aggregate = spoken.get(key);
  if (aggregate !== undefined) return aggregate;
  const titles = new Map(graph.nodes.map((node) => [elementKey(node.ref), spokenTitle(node)]));
  const node = graph.nodes.find((candidate) => elementKey(candidate.ref) === key);
  if (node !== undefined) {
    if (isNotReadNode(node)) return [`${profile?.entityTypes.find((entry) => entry.type === node.ref.entityType)?.displayName ?? UNMAPPED_TITLE}, ${SAVED_LAYOUT_NOT_READ}`, ...(pins.has(key) ? ['pinned'] : [])].join(', ');
    if (isUnmappedNode(node)) return [`${UNMAPPED_TITLE}, ${NO_LONGER_MAPPED.toLowerCase()}`, ...(pins.has(key) ? ['pinned'] : [])].join(', ');
    const typeName = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType)?.displayName ?? node.ref.entityType;
    const style = styleLookOf(node, profile);
    return [spokenTitle(node), typeName, ...(pins.has(key) ? ['pinned'] : []), ...(style === undefined ? [] : [`${STYLE_TIP_LABEL.toLowerCase()}: ${style.labels.join(', ')}`])].join(', ');
  }
  const edge = graph.edges.find((candidate) => edgeKey(candidate.ref) === key);
  if (edge === undefined) return undefined;
  if (isNotReadEdge(edge)) return `${SAVED_LAYOUT_NOT_READ}, from ${titles.get(elementKey(edge.from)) ?? ''} to ${titles.get(elementKey(edge.to)) ?? ''}`;
  if (isUnmappedEdge(edge)) return `${NO_LONGER_MAPPED}, from ${titles.get(elementKey(edge.from)) ?? ''} to ${titles.get(elementKey(edge.to)) ?? ''}`;
  const { type, count, origin } = relationshipParts(edge);
  const label = [type, count, origin].filter((part) => part !== undefined).join(' · ');
  return `${label}, from ${titles.get(elementKey(edge.from)) ?? ''} to ${titles.get(elementKey(edge.to)) ?? ''}`;
}
