import type { EdgeRef, ElementRef, GraphEdge, GraphNode, StoredElements } from '@neburyx/contracts';
import { canonicalJson } from '../gate/cursor/binding.js';
import type { StoredReferences } from '../investigations/stored-references.js';
import { decodeStored, encodeStored } from '../reference/stored-text.js';

interface Conversion {
  readonly element: (ref: ElementRef) => ElementRef;
  /** A stored relationship's own ID. */
  readonly own: (id: string) => string;
}

function converted(ref: EdgeRef, { element, own }: Conversion): EdgeRef {
  if ('stableId' in ref) return { ...ref, stableId: own(ref.stableId) };
  if ('derived' in ref) return { ...ref, derived: { ...ref.derived, from: element(ref.derived.from), to: element(ref.derived.to) } };
  return { ...ref, aggregate: { ...ref.aggregate, from: element(ref.aggregate.from), to: element(ref.aggregate.to) } };
}

const convertedAll = ({ entities, relationships }: StoredElements, conversion: Conversion): StoredElements => ({
  entities: entities.map(conversion.element),
  relationships: relationships.map((ref) => converted(ref, conversion)),
});

const distinct = <T>(list: readonly T[]): T[] => [...new Map(list.map((entry) => [canonicalJson(entry), entry])).values()];

/** Every element a file made from these items names: the entities, both ends of every relationship and the relationships; `supports` adds the relationships a derived one names, for a file that writes them. */
export function namedElementsOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[], { supports }: { readonly supports: boolean }): StoredElements {
  return {
    entities: distinct([...nodes.map((node) => node.ref), ...edges.flatMap((edge) => [edge.from, edge.to])]),
    relationships: distinct(edges.flatMap((edge) => [edge.ref, ...(supports ? (edge.derivation?.supportingEdgeRefs ?? []) : [])])),
  };
}

/** What a table of entities names: the entities it lists and, where a column is taken from them, the supporting relationships themselves; never the other end of one, which the file does not name. */
export function namedByEntityTable(listed: readonly GraphNode[], supports: readonly GraphEdge[]): StoredElements {
  return { entities: distinct(listed.map((node) => node.ref)), relationships: distinct(supports.map((edge) => edge.ref)) };
}

/** References as a row keeps them: every ID in the form PostgreSQL can hold, a keyed type's as its token. */
export function rowReferencesOf(references: Pick<StoredReferences, 'toStored'>, named: StoredElements): StoredElements {
  return convertedAll(named, { element: (ref) => ({ ...ref, stableId: references.toStored(ref.sourceId, ref.entityType, ref.stableId) }), own: encodeStored });
}

/** A row's references as the API returns them under the mapping as it is now. */
export function apiReferencesOf(references: Pick<StoredReferences, 'entityId'>, held: StoredElements): StoredElements {
  return convertedAll(held, { element: (ref) => ({ ...ref, stableId: references.entityId(ref.sourceId, ref.entityType, ref.stableId) }), own: decodeStored });
}
