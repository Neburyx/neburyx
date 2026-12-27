import { edgeRefSchema, elementRefSchema, MAX_REFERENCE_VALUE_CHARACTERS, type EdgeRef, type ElementRef, type GraphEdge, type GraphNode, type StoredElements } from '@neburyx/contracts';
import { z } from 'zod';
import { canonicalJson } from '../gate/cursor/binding.js';
import type { StoredReferences } from '../investigations/stored-references.js';
import { checkLimitPassed, endsOf } from '../investigations/visible-items.js';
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

/** What a table of entities names: the entities it lists and the supporting relationships its counted columns were taken from; never the other end of one, which the file does not name. */
export function namedByEntityTable(listed: readonly GraphNode[], supports: readonly GraphEdge[]): StoredElements {
  return { entities: distinct(listed.map((node) => node.ref)), relationships: distinct(supports.map((edge) => edge.ref)) };
}

/** References as a row keeps them: every ID in the form PostgreSQL can hold, a keyed type's as its token. */
export function rowReferencesOf(references: Pick<StoredReferences, 'toStored'>, named: StoredElements): StoredElements {
  return convertedAll(named, { element: (ref) => ({ ...ref, stableId: references.toStored(ref.sourceId, ref.entityType, ref.stableId) }), own: encodeStored });
}

/** A row's references as the API returns them under the mapping as it is now. */
function apiReferencesOf(references: Pick<StoredReferences, 'entityId'>, held: StoredElements): StoredElements {
  return convertedAll(held, { element: (ref) => ({ ...ref, stableId: references.entityId(ref.sourceId, ref.entityType, ref.stableId) }), own: decodeStored });
}

const storedElementsSchema = z.strictObject({ entities: z.array(elementRefSchema), relationships: z.array(edgeRefSchema) });

const fitsARead = (value: string): boolean => value.length <= MAX_REFERENCE_VALUE_CHARACTERS;

/** Whether the source can be asked about a stored entity ID: its value is no longer than a read takes, and for a keyed type the stored text is a token that this deployment reads. */
function askable(references: Pick<StoredReferences, 'entityId' | 'rawValue'>, { sourceId, entityType, stableId }: ElementRef): boolean {
  const keyed = references.rawValue(sourceId, entityType, stableId);
  // a text that is not a token this deployment reads comes back as it is
  return keyed === undefined ? fitsARead(references.entityId(sourceId, entityType, stableId)) : keyed !== decodeStored(stableId) && fitsARead(keyed);
}

/** A row's references for a check of all of them; `undefined` when the row does not say what its file holds in a form that one check can read. */
export function checkableReferencesOf(references: Pick<StoredReferences, 'entityId' | 'rawValue'>, held: unknown, sourceId: string): StoredElements | undefined {
  const parsed = storedElementsSchema.safeParse(held);
  if (!parsed.success) return undefined;
  const { entities, relationships } = parsed.data;
  const elements = [...entities, ...relationships.flatMap(endsOf)];
  if ([...elements, ...relationships].some((ref) => ref.sourceId !== sourceId)) return undefined;
  if (!elements.every((ref) => askable(references, ref)) || !relationships.every((ref) => !('stableId' in ref) || fitsARead(decodeStored(ref.stableId)))) return undefined;
  const all = apiReferencesOf(references, parsed.data);
  return checkLimitPassed(all) === undefined ? all : undefined;
}
