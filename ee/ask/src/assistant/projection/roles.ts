/** The roles of a source, typed from the mapping's neutral field names; the names of types and properties come from the mapping, never from code. */
export interface IdentifierRole {
  readonly entityType: string;
  /** The property that holds the identifier's value, when the mapping names one. */
  readonly valueProperty?: string;
  /** The mapping's own class of that property, when the entity type declares one for it. */
  readonly valueClass?: string;
}

export type UnitRole = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'property'; readonly property: string };

export interface ValueRelationshipRole {
  readonly type: string;
  readonly valueProperty?: string;
  readonly timeProperty?: string;
  readonly unit?: UnitRole;
}

/** An entity type that stands for a link between two others: its two leg relationship types and the properties of its own that hold the value, the time and the unit. */
export interface IntermediaryRole {
  readonly entityType: string;
  readonly firstLeg: string;
  readonly secondLeg: string;
  readonly valueProperty?: string;
  readonly timeProperty?: string;
  readonly unit?: UnitRole;
}

export interface ProjectionRoles {
  readonly actors: readonly string[];
  readonly intermediaries?: readonly IntermediaryRole[];
  readonly identifiers: readonly IdentifierRole[];
  readonly relationships: readonly ValueRelationshipRole[];
}

export const NO_ROLES: ProjectionRoles = { actors: [], identifiers: [], relationships: [] };

export const NODE_ROLES = { actor: 'actor', identifier: 'identifier' } as const;
export const EDGE_ROLE = 'value';

/** The key under which an identifier's value is carried. The two forms cannot produce the same string: a mapping class and an entity type of the same name never share a key. */
export const identifierValueKey = (role: IdentifierRole): { readonly key: string; readonly scope: 'class' | 'type' } =>
  role.valueClass === undefined ? { key: `identifier_value:type:${role.entityType}`, scope: 'type' } : { key: `identifier_value:class:${role.valueClass}`, scope: 'class' };
