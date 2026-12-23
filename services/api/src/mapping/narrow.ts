import type { PolicyDecision } from '@neburyx/contracts';
import { validatePattern } from '../patterns/validate.js';
import { PRESET_BINDINGS } from './build.js';
import type { EntityModel, IntermediaryModel, PresetModel, SourceModel } from './model.js';

/** The entity and relationship types a person's decision hides on one source. */
export interface Restriction {
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
}

export function restrictionOf(decision: PolicyDecision | undefined): Restriction | undefined {
  if (decision?.allowed !== true) return undefined;
  const { restrictedEntityTypes: entityTypes, restrictedRelationshipTypes: relationshipTypes } = decision;
  return entityTypes.length === 0 && relationshipTypes.length === 0 ? undefined : { entityTypes, relationshipTypes };
}

/** The same text for the same restriction, in whatever order it names its types; empty for none. */
export const restrictionKeyOf = (restriction: Restriction | undefined): string =>
  restriction === undefined ? '' : JSON.stringify([[...restriction.entityTypes].sort(), [...restriction.relationshipTypes].sort()]);

export interface NarrowedSource {
  /** The mapping without what is hidden: nothing built from it can name a hidden type. */
  readonly source: SourceModel;
  /** The labels no node of an answer may carry, whatever other label it has. */
  readonly hiddenLabels: readonly string[];
  /** The restricted entity types and every type that has the label of one of them. */
  readonly hiddenEntityTypes: ReadonlySet<string>;
  readonly hiddenRelationshipTypes: ReadonlySet<string>;
  /** The derived rules whose stop lists apply to the types that stay. */
  readonly stopRules: SourceModel['derived'];
}

/**
 * The names a source keeps a precomputed degree or its date under. Such a property holds a number of all the relationships of a node, the hidden ones with the others, so nobody with a restriction is given one, on any
 * entity type: a node may carry the labels of several types and be read as any of them.
 */
const degreeNamesOf = (source: SourceModel): ReadonlySet<string> =>
  new Set(source.entities.flatMap((entity) => (entity.degree ?? []).flatMap((each) => [each.property, ...(each.observedAt === undefined ? [] : [each.observedAt])])));

const recordWithout = <Value>(record: Readonly<Record<string, Value>> | undefined, names: ReadonlySet<string>): Readonly<Record<string, Value>> | undefined => {
  const kept = Object.entries(record ?? {}).filter(([property]) => !names.has(property));
  return kept.length === 0 ? undefined : Object.fromEntries(kept);
};

function intermediaryWithout({ valueProperty, timeProperty, unit, ...legs }: IntermediaryModel, names: ReadonlySet<string>): IntermediaryModel {
  const value = valueProperty === undefined || names.has(valueProperty) ? undefined : valueProperty;
  // a unit belongs to the value, so it goes when the value does
  const keptUnit = value === undefined || (unit?.kind === 'property' && names.has(unit.property)) ? undefined : unit;
  return {
    ...legs,
    ...(value === undefined ? {} : { valueProperty: value }),
    ...(timeProperty === undefined || names.has(timeProperty) ? {} : { timeProperty }),
    ...(keptUnit === undefined ? {} : { unit: keptUnit }),
  };
}

/** The entity type with no degree declaration and no other listing of a degree property. A title built from one becomes the title of a type that declares none: the stable ID. */
function withoutDegree(entity: EntityModel, names: ReadonlySet<string>): EntityModel {
  if (names.size === 0) return entity;
  const kept = (properties: readonly string[]): string[] => properties.filter((property) => !names.has(property));
  const { degree: _degree, kinds, propertyDisplay, piiClasses, sortable, identifierValueProperty, intermediary, screening, display, ...rest } = entity;
  const retitled = entity.titleProperties.some((property) => names.has(property));
  const { stateProperty, ...shown } = display;
  const keptKinds = recordWithout(kinds, names);
  const keptPropertyDisplay = recordWithout(propertyDisplay, names);
  const keptClasses = recordWithout(piiClasses, names);
  const keptSortable = kept(sortable ?? []);
  const keptScreening = screening === undefined ? undefined : { names: kept(screening.names), identifiers: screening.identifiers.filter((identifier) => !names.has(identifier.property)) };
  return {
    ...rest,
    ...(retitled ? { title: `{${entity.stableId}}`, titleProperties: [entity.stableId], titleUsesPii: entity.pii.includes(entity.stableId) } : {}),
    search: kept(entity.search),
    reference: kept(entity.reference),
    pii: kept(entity.pii),
    filterable: kept(entity.filterable),
    ...(keptKinds === undefined ? {} : { kinds: keptKinds }),
    ...(keptPropertyDisplay === undefined ? {} : { propertyDisplay: keptPropertyDisplay }),
    ...(keptClasses === undefined ? {} : { piiClasses: keptClasses }),
    ...(keptSortable.length === 0 ? {} : { sortable: keptSortable }),
    ...(identifierValueProperty === undefined || names.has(identifierValueProperty) ? {} : { identifierValueProperty }),
    ...(intermediary === undefined ? {} : { intermediary: intermediaryWithout(intermediary, names) }),
    ...(keptScreening === undefined || keptScreening.names.length + keptScreening.identifiers.length === 0 ? {} : { screening: keptScreening }),
    display: { ...shown, keyProperties: kept(display.keyProperties), ...(stateProperty === undefined || names.has(stateProperty) ? {} : { stateProperty }) },
  };
}

/**
 * The source as a person with the restriction sees it. A label wins over a type: every entity type that has the label of a restricted one is hidden with it. A relationship declaration that touches a hidden
 * entity type is left out with those of the restricted relationship types, and so is every derived rule, preset, built-in definition and style rule that names something hidden.
 */
export function narrowSource(source: SourceModel, restriction: Restriction): NarrowedSource {
  const restricted = new Set(restriction.entityTypes);
  const labels = new Set(source.entities.filter((entity) => restricted.has(entity.type)).map((entity) => entity.label));
  const hiddenEntityTypes = new Set(source.entities.filter((entity) => labels.has(entity.label)).map((entity) => entity.type));
  const hiddenRelationshipTypes = new Set(restriction.relationshipTypes);
  const relationships = source.relationships.filter((row) => !hiddenRelationshipTypes.has(row.type) && !hiddenEntityTypes.has(row.from) && !hiddenEntityTypes.has(row.to));
  const relationshipTypes = new Set(relationships.map((row) => row.type));
  const namesHidden = (rule: SourceModel['derived'][number]): boolean =>
    [rule.from, rule.to, ...rule.via].some((name, index) => (index < 2 || index % 2 === 1 ? hiddenEntityTypes.has(name) : hiddenRelationshipTypes.has(name)));
  const visiblePreset = (preset: PresetModel): boolean =>
    PRESET_BINDINGS[preset.template].every((binding) => {
      const value = preset.bind[binding.key];
      if (value === undefined) return false;
      return binding.mapped === 'entity' ? !hiddenEntityTypes.has(value) : relationshipTypes.has(value);
    });
  const presets = source.presets.filter(visiblePreset);
  const degreeNames = degreeNamesOf(source);
  const stopsOnDegree = (rule: SourceModel['derived'][number]): boolean => rule.stopListProperty !== undefined && degreeNames.has(rule.stopListProperty);
  const { demoCase, ...rest } = source;
  const base: SourceModel = {
    ...rest,
    entities: source.entities.filter((entity) => !hiddenEntityTypes.has(entity.type)).map((entity) => withoutDegree(entity, degreeNames)),
    relationships,
    // a rule that stops on a degree is left out whole: without its stop it would derive links it never gives
    derived: source.derived.filter((rule) => !namesHidden(rule) && !stopsOnDegree(rule)),
    presets,
    styleRules: source.styleRules.filter((rule) => !hiddenEntityTypes.has(rule.appliesTo) && !degreeNames.has(rule.when.property)),
    ...(demoCase === undefined || hiddenEntityTypes.has(demoCase.entityType) ? {} : { demoCase }),
  };
  const definitions = source.builtInDefinitions?.filter((each) => validatePattern(each.definition, base, { mask: false }).length === 0);
  const kept = { preset: new Set(presets.map((preset) => preset.id)), definition: new Set(definitions?.map((definition) => definition.id)) };
  const narrowed: SourceModel = {
    ...base,
    ...(definitions === undefined ? {} : { builtInDefinitions: definitions }),
    ...(source.patternOrder === undefined ? {} : { patternOrder: source.patternOrder.filter((entry) => kept[entry.form].has(entry.id)) }),
  };
  // the stop lists of every rule of the mapping still apply to a type that stays, save one kept in a degree property
  const stopRules = source.derived.map((rule) => {
    if (!stopsOnDegree(rule)) return rule;
    const { stopListProperty: _degree, ...kept } = rule;
    return kept;
  });
  return { source: narrowed, stopRules, hiddenLabels: [...labels], hiddenEntityTypes, hiddenRelationshipTypes };
}
