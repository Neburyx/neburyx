import type { GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { isNotReadEdge, isNotReadNode, isUnmappedEdge, isUnmappedNode } from '../draft/unmapped.js';
import { propertyText, propertyView } from '../inspector/property-text.js';
import { COLUMN_COPY } from './column-copy.js';
import type { CellValue } from './row-model.js';

/** What a property column shows in one row: the value (or its mask), or the word that says why there is none. */
export type PropertyCell = { readonly kind: 'value'; readonly value: CellValue } | { readonly kind: 'word'; readonly text: string };

const word = (text: string): PropertyCell => ({ kind: 'word', text });

/** The cell of a row whose type lists the property: a read item without a value for it holds none. The server sends a value it could not describe with no value, as it sends one that is missing, so both read as empty. */
function listedCell(properties: readonly GraphProperty[], notRead: boolean, key: string): PropertyCell {
  if (notRead) return word(COLUMN_COPY.unavailable);
  const property = properties.find((candidate) => candidate.key === key);
  if (property === undefined) return word(COLUMN_COPY.empty);
  const view = propertyView(property);
  if (view.kind === 'left-out') return { kind: 'value', value: { text: '', masked: false, cut: view.cut, leftOut: true } };
  if (property.value === undefined || property.value === null) return word(COLUMN_COPY.empty);
  if (view.kind === 'cut') return { kind: 'value', value: { text: view.text, masked: false, cut: view.cut } };
  return { kind: 'value', value: { text: propertyText(property), masked: property.masked } };
}

export function entityPropertyCell(node: GraphNode, profile: SourceProfile | undefined, key: string): PropertyCell {
  if (isUnmappedNode(node)) return word(COLUMN_COPY.notMapped);
  const type = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType);
  if (type === undefined || !type.properties.includes(key)) return word(COLUMN_COPY.notMapped);
  return listedCell(node.properties, isNotReadNode(node), key);
}

/** The mapping rows that list properties for a relationship: none for an aggregate, a rule-derived or an unmapped one. */
export function relationshipRowsOf(profile: SourceProfile, edge: GraphEdge): readonly SourceProfile['relationshipTypes'][number][] {
  const ref = edge.ref;
  if ('aggregate' in ref || 'derived' in ref || edge.semantics === 'derived' || isUnmappedEdge(edge)) return [];
  const { from, to } = ref;
  return profile.relationshipTypes.filter((row) => !row.aggregate && row.type === edge.type && row.from === from && row.to === to);
}

export function relationshipPropertyCell(edge: GraphEdge, profile: SourceProfile | undefined, key: string): PropertyCell {
  const listed = profile !== undefined && relationshipRowsOf(profile, edge).some((row) => row.properties.includes(key));
  if (!listed) return word(COLUMN_COPY.notMapped);
  return listedCell(edge.properties, isNotReadEdge(edge), key);
}

/**
 * A property column is right-aligned when a listing type declares its kind a number and none declares another kind, or, when none declares a kind, every loaded value that is
 * not masked has the number data class (at least one such value).
 */
export function isNumericColumn(declared: readonly (string | undefined)[], properties: readonly (GraphProperty | undefined)[]): boolean {
  const kinds = new Set(declared.filter((kind) => kind !== undefined && kind !== 'unknown'));
  if (kinds.size > 0) return kinds.size === 1 && kinds.has('number');
  const values = properties.filter((property) => property !== undefined && !property.masked && property.value !== undefined && property.value !== null);
  return values.length > 0 && values.every((property) => property?.dataClass === 'number');
}
