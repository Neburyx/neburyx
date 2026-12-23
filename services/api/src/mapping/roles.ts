import type { AnalysisRoles, PiiClass, RelationshipEnds } from '@neburyx/contracts';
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

/**
 * The stop-list properties of each entity type, from the derived rules: a rule's `stop_list_property` puts on the stop list a record of each entity type its chain passes through (the odd entries of `via`), and a type that several rules pass through
 * takes each of their properties. A record is on the stop list when one of its type's properties is `true`. Absent for a type no rule with a stop list passes through.
 */
export function stopListPropertiesOf(rules: readonly { readonly via: readonly string[]; readonly stopListProperty?: string }[]): ReadonlyMap<string, readonly string[]> {
  const byType = new Map<string, readonly string[]>();
  for (const rule of rules) {
    const property = rule.stopListProperty;
    if (property === undefined) continue;
    for (const middle of rule.via.filter((_entry, index) => index % 2 === 1)) byType.set(middle, [...new Set([...(byType.get(middle) ?? []), property])]);
  }
  return byType;
}

/** The entity types each relationship type of a source joins, in the mapping's order; none for an unknown source. */
export const relationshipEndsOf = (source: Pick<SourceModel, 'relationships'> | undefined): readonly RelationshipEnds[] =>
  (source?.relationships ?? []).map((relationship) => ({ type: relationship.type, from: relationship.from, to: relationship.to, ...(relationship.observedAt === undefined ? {} : { timed: true as const }) }));

/** Whether the source declares a relationship for both legs of the role at its entity type; a view that hides one does not. */
const hasBothLegs = (source: Pick<SourceModel, 'relationships'>, role: IntermediaryRole): boolean =>
  source.relationships.some((row) => row.type === role.firstLeg && row.to === role.entityType) && source.relationships.some((row) => row.type === role.secondLeg && row.from === role.entityType);

/** The analysis roles of a source in the shape the extension seam carries them (`AnalysisRoles`): from the accessors above, empty lists when the mapping declares none, never a default. */
export function analysisRolesOf(source: SourceModel | undefined): AnalysisRoles {
  if (source === undefined) return { actors: [], identifiers: [], relationships: [], intermediaries: [] };
  const valueByType = new Map(identifierValueRoles(source).map((role) => [role.entityType, role] as const));
  return {
    actors: actorEntityTypes(source).map((entity) => entity.type),
    identifiers: identifierEntityTypes(source).map((entity) => {
      const value = valueByType.get(entity.type);
      return { entityType: entity.type, ...(value === undefined ? {} : { valueProperty: value.property, ...(value.piiClass === undefined ? {} : { valueClass: value.piiClass }) }) };
    }),
    relationships: valueRelationships(source).flatMap((relationship) => {
      const analysis = relationship.analysis;
      if (analysis?.valueProperty === undefined) return [];
      return [
        {
          type: relationship.type,
          valueProperty: analysis.valueProperty,
          ...(analysis.timeProperty === undefined ? {} : { timeProperty: analysis.timeProperty }),
          ...(analysis.unit === undefined ? {} : { unit: analysis.unit }),
          hasTime: analysis.timeProperty !== undefined || relationship.observedAt !== undefined,
        },
      ];
    }),
    intermediaries: intermediaryRoles(source).filter((role) => hasBothLegs(source, role)).map((role) => ({
      entityType: role.entityType,
      firstLeg: role.firstLeg,
      secondLeg: role.secondLeg,
      ...(role.valueProperty === undefined ? {} : { valueProperty: role.valueProperty }),
      ...(role.timeProperty === undefined ? {} : { timeProperty: role.timeProperty }),
      ...(role.unit === undefined ? {} : { unit: role.unit }),
      hasTime: role.timeProperty !== undefined,
    })),
  };
}
