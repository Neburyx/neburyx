import type { PolicyDecision } from '@neburyx/contracts';
import { validatePattern } from '../patterns/validate.js';
import { PRESET_BINDINGS } from './build.js';
import type { PresetModel, SourceModel } from './model.js';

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
}

/** A degree property holds a number of all the relationships of a node, the hidden ones with the others, so nobody with a restriction is given it. */
const withoutDegree = (entity: SourceModel['entities'][number]): SourceModel['entities'][number] => {
  const { degree, ...kept } = entity;
  return degree === undefined ? entity : kept;
};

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
  const { demoCase, ...rest } = source;
  const base: SourceModel = {
    ...rest,
    entities: source.entities.filter((entity) => !hiddenEntityTypes.has(entity.type)).map(withoutDegree),
    relationships,
    derived: source.derived.filter((rule) => !namesHidden(rule)),
    presets,
    styleRules: source.styleRules.filter((rule) => !hiddenEntityTypes.has(rule.appliesTo)),
    ...(demoCase === undefined || hiddenEntityTypes.has(demoCase.entityType) ? {} : { demoCase }),
  };
  const definitions = source.builtInDefinitions?.filter((each) => validatePattern(each.definition, base, { mask: false }).length === 0);
  const kept = { preset: new Set(presets.map((preset) => preset.id)), definition: new Set(definitions?.map((definition) => definition.id)) };
  const narrowed: SourceModel = {
    ...base,
    ...(definitions === undefined ? {} : { builtInDefinitions: definitions }),
    ...(source.patternOrder === undefined ? {} : { patternOrder: source.patternOrder.filter((entry) => kept[entry.form].has(entry.id)) }),
  };
  return { source: narrowed, hiddenLabels: [...labels], hiddenEntityTypes, hiddenRelationshipTypes };
}
