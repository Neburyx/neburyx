import type { PiiClass } from '@neburyx/contracts';
import type { EntityModel, EntityScreening, IntermediaryModel, RelationshipModel, SourceModel } from './model.js';

/** The entity types the mapping declares as identifiers; empty when it declares none, never a default. */
export const identifierEntityTypes = (source: Pick<SourceModel, 'entities'>): readonly EntityModel[] => source.entities.filter((entity) => entity.analysisRole === 'identifier');

/** The relationship rows the mapping gives a value property; empty when it declares none, never a default. */
export const valueRelationships = (source: Pick<SourceModel, 'relationships'>): readonly RelationshipModel[] => source.relationships.filter((relationship) => relationship.analysis?.valueProperty !== undefined);

/** The entity types the mapping declares as actors (the parties of a link); empty when it declares none. */
export const actorEntityTypes = (source: Pick<SourceModel, 'entities'>): readonly EntityModel[] => source.entities.filter((entity) => entity.analysisRole === 'actor');

export interface IntermediaryRole extends IntermediaryModel {
  readonly entityType: string;
}

/** The entity types the mapping declares as intermediaries, with their legs and properties; empty when it declares none. */
export const intermediaryRoles = (source: Pick<SourceModel, 'entities'>): readonly IntermediaryRole[] =>
  source.entities.flatMap((entity) => (entity.intermediary === undefined ? [] : [{ entityType: entity.type, ...entity.intermediary }]));

export interface IdentifierValueRole {
  readonly entityType: string;
  readonly property: string;
  /** The mapping's own class of the property, when the entity type declares one for it. */
  readonly piiClass?: PiiClass;
}

/** The identifier types that name the property holding the identifier's value; an identifier with none is not listed. */
export const identifierValueRoles = (source: Pick<SourceModel, 'entities'>): readonly IdentifierValueRole[] =>
  identifierEntityTypes(source).flatMap((entity) => {
    const property = entity.identifierValueProperty;
    if (property === undefined) return [];
    const piiClass = entity.piiClasses?.[property];
    return [{ entityType: entity.type, property, ...(piiClass === undefined ? {} : { piiClass }) }];
  });

/** The properties each entity type carries a name or an identifier in, for screening, keyed by entity type; a type with no `screening` block is absent, and a source with none gives an empty map, never a default or a guess. */
export const screeningRolesOf = (source: Pick<SourceModel, 'entities'> | undefined): ReadonlyMap<string, EntityScreening> =>
  new Map((source?.entities ?? []).flatMap((entity): [string, EntityScreening][] => (entity.screening === undefined ? [] : [[entity.type, entity.screening]])));
