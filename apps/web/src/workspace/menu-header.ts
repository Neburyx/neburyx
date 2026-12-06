import { shownTitle, titleCutLabel } from '../cut/cut-label.js';
import type { SourceProfile } from '@neburyx/contracts';
import { arrowOf } from '../evidence/copy.js';
import { entityLook } from '../canvas/entity-look.js';
import { relationshipParts } from '../canvas/relationship-look.js';
import { isNotReadEdge, isNotReadNode, isUnmappedEdge, isUnmappedNode, NO_LONGER_MAPPED, SAVED_LAYOUT_NOT_READ, UNMAPPED_TITLE } from '../draft/unmapped.js';
import type { LoadedGraph } from '../state/loaded-graph.js';
import { edgeKey, elementKey } from '../state/keys.js';
import type { OpenMenu } from '../state/presentation-state.js';
import { entityRows, relationshipRows } from '../table/row-model.js';
import { selectedCount } from '../table/copy.js';

export interface MenuHeader {
  readonly title: string;
  readonly detail?: string;
}

/** What a stored relationship is called where the canvas draws no word for it. */
const STORED_ORIGIN = 'sourced';

/** The header of the menu of an entity (its ref, then its type and state) or of a relationship (its type, count and origin, then its endpoints by display title and, when it is derived, its rule); a row menu of the table has one line, which counts the selected items when it is about several; none for the canvas, and none for an item that is not loaded. */
export function menuHeader(open: OpenMenu, graph: LoadedGraph, profile: SourceProfile | undefined, selected = 1): MenuHeader | undefined {
  if (selected > 1 && (open.kind === 'table-entity' || open.kind === 'table-relationship')) return { title: selectedCount(selected) };
  if (open.kind === 'node') {
    const node = graph.nodes.find((candidate) => elementKey(candidate.ref) === open.key);
    if (node === undefined) return undefined;
    if (isNotReadNode(node)) return { title: profile?.entityTypes.find((entry) => entry.type === node.ref.entityType)?.displayName ?? UNMAPPED_TITLE, detail: SAVED_LAYOUT_NOT_READ };
    if (isUnmappedNode(node)) return { title: UNMAPPED_TITLE, detail: NO_LONGER_MAPPED };
    // the reference of a keyed entity is a token that means nothing to a person: its display title (masked under a mask) stands in the header
    const keyed = profile?.entityTypes.find((candidate) => candidate.type === node.ref.entityType)?.keyed === true;
    return { title: keyed ? shownTitle(node.display) : node.ref.stableId, detail: node.display.truncated === undefined ? entityLook(node, profile).line2 : `${entityLook(node, profile).line2} · ${titleCutLabel(node.display.truncated)}` };
  }
  if (open.kind === 'relationship') {
    const edge = graph.edges.find((candidate) => edgeKey(candidate.ref) === open.key);
    if (edge === undefined) return undefined;
    if (isNotReadEdge(edge)) return { title: 'Saved relationship', detail: SAVED_LAYOUT_NOT_READ };
    if (isUnmappedEdge(edge)) return { title: 'Unmapped relationship', detail: NO_LONGER_MAPPED };
    const { type, count, origin } = relationshipParts(edge);
    const title = [type, count, origin ?? STORED_ORIGIN].filter((part) => part !== undefined).join(' · ');
    const nameOf = (end: typeof edge.from): string => {
      const loaded = graph.nodes.find((candidate) => elementKey(candidate.ref) === elementKey(end));
      if (loaded !== undefined) return shownTitle(loaded.display);
      const type = profile?.entityTypes.find((candidate) => candidate.type === end.entityType);
      return type?.keyed === true ? type.displayName : end.stableId;
    };
    const ends = `${nameOf(edge.from)} ${arrowOf(edge.ref, profile)} ${nameOf(edge.to)}`;
    const observed = 'aggregate' in edge.ref && edge.observedFirst !== undefined ? ` · first ${edge.observedFirst} · last ${edge.observedLast ?? edge.observedFirst}` : '';
    const rule = edge.semantics === 'derived' && edge.derivation !== undefined ? ` · ${edge.derivation.ruleId} v${edge.derivation.ruleVersion}` : '';
    return { title, detail: `${ends}${observed}${rule}` };
  }
  // a row menu of the table is headed by what its row shows: the entity's name, or the relationship's type
  if (open.kind === 'table-entity') {
    const node = graph.nodes.find((candidate) => elementKey(candidate.ref) === open.key);
    const [row] = node === undefined ? [] : entityRows([node], [], profile);
    return row === undefined ? undefined : { title: row.title.text };
  }
  if (open.kind === 'table-relationship') {
    const edge = graph.edges.find((candidate) => edgeKey(candidate.ref) === open.key);
    const [row] = edge === undefined ? [] : relationshipRows([edge], graph.nodes, profile);
    return row === undefined ? undefined : { title: row.name };
  }
  return undefined;
}
