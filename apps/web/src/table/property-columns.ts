import type { GraphEdge, GraphNode, SourceProfile } from '@neburyx/contracts';
import { isUnmappedNode } from '../draft/unmapped.js';
import { relationshipRowsOf } from './property-cells.js';

type EntityTypeProfile = SourceProfile['entityTypes'][number];
type Listing = Pick<EntityTypeProfile, 'properties' | 'propertyDisplay'>;

/** A property the mapping lists for a type present in the loaded items, offered as a column. */
export interface PropertyColumn {
  readonly key: string;
  /** The mapping's label, when every type that lists the property gives the same one. */
  readonly label?: string;
  /** The unit, when every type that lists the property gives the same one. */
  readonly unit?: string;
}

/** The one value every listing gives, or nothing when one gives none or two differ. */
function agreed(values: readonly (string | undefined)[]): string | undefined {
  const [first] = values;
  return first !== undefined && values.every((value) => value === first) ? first : undefined;
}

function columnsOf(listings: readonly Listing[]): readonly PropertyColumn[] {
  const keys = [...new Set(listings.flatMap((listing) => listing.properties))];
  return keys.map((key): PropertyColumn => {
    const listing = listings.filter((entry) => entry.properties.includes(key)).map((entry) => entry.propertyDisplay?.[key]);
    const label = agreed(listing.map((display) => display?.label));
    const unit = agreed(listing.map((display) => display?.unit));
    return { key, ...(label === undefined ? {} : { label }), ...(unit === undefined ? {} : { unit }) };
  });
}

/** The properties of the entity types present among the loaded entities, in the profile's order of types and of properties, one column per key. */
export function entityPropertyColumns(profile: SourceProfile | undefined, nodes: readonly GraphNode[]): readonly PropertyColumn[] {
  if (profile === undefined) return [];
  const present = new Set(nodes.filter((node) => !isUnmappedNode(node)).map((node) => node.ref.entityType));
  return columnsOf(profile.entityTypes.filter((type) => present.has(type.type)));
}

/** As for entities, over the mapping rows of the loaded stored relationships. */
export function relationshipPropertyColumns(profile: SourceProfile | undefined, edges: readonly GraphEdge[]): readonly PropertyColumn[] {
  if (profile === undefined) return [];
  const present = new Set(edges.flatMap((edge) => relationshipRowsOf(profile, edge)));
  return columnsOf(profile.relationshipTypes.filter((row) => present.has(row)));
}
