import type { EntityModel, RelationshipModel, SourceModel } from './model.js';

/** The entity types the mapping declares as identifiers; empty when it declares none, never a default. */
export const identifierEntityTypes = (source: Pick<SourceModel, 'entities'>): readonly EntityModel[] => source.entities.filter((entity) => entity.analysisRole === 'identifier');

/** The relationship rows the mapping gives a value property; empty when it declares none, never a default. */
export const valueRelationships = (source: Pick<SourceModel, 'relationships'>): readonly RelationshipModel[] => source.relationships.filter((relationship) => relationship.analysis?.valueProperty !== undefined);
