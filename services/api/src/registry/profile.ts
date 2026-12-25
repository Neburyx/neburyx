import type { FilterKind, SourceProfile, StyleEffect, TypeDescriptions } from '@neburyx/contracts';
import { isKeyed, type SourceModel } from '../mapping/model.js';
import { entityProjection, relationshipProjection } from '../mapping/projection.js';
import { canonicalBind, sortedEntries } from './canonical.js';
import { mappingExcerptOf } from './excerpt.js';
import { conditionText } from './style-condition.js';

/** The presets of a source as a client reads them, in the mapping's order. */
export function presetProfilesOf(source: SourceModel): SourceProfile['presets'] {
  return source.presets.map((preset) => ({
    id: preset.id,
    name: preset.name,
    template: preset.template,
    bind: canonicalBind(preset.bind),
    labels: sortedEntries(preset.labels).map(([key, text]) => ({ key, text })),
  }));
}

/** The kind of each filterable property as the mapping declares it, `unknown` where it does not; the row's time property is listed when the mapping declares its kind. Nothing is read from the source. */
function filterKindsOf(filterable: readonly string[], kinds: Readonly<Record<string, FilterKind>> | undefined): Record<string, FilterKind | 'unknown'> {
  const declared = kinds ?? {};
  const names = [...filterable, ...Object.keys(declared).filter((property) => !filterable.includes(property))];
  return Object.fromEntries(names.map((property) => [property, Object.hasOwn(declared, property) ? (declared[property] ?? 'unknown') : 'unknown']));
}

/** The types of a source with the description the mapping gives each, when it gives one; none for an unknown source. */
export function typeDescriptionsOf(source: SourceModel | undefined): TypeDescriptions {
  const entityTypes = (source?.entities ?? []).map((entity) => ({ type: entity.type, label: entity.label, displayName: entity.display.name ?? entity.label, ...(isKeyed(entity) ? { keyed: true } : {}), ...(entity.description === undefined ? {} : { description: entity.description }), ...(entity.propertyDisplay === undefined ? {} : { propertyDisplay: entity.propertyDisplay }) }));
  const relationshipTypes = (source?.relationships ?? []).map((relationship) => ({ type: relationship.type, ...(relationship.description === undefined ? {} : { description: relationship.description }), ...(relationship.propertyDisplay === undefined ? {} : { propertyDisplay: relationship.propertyDisplay }) }));
  return { entityTypes, relationshipTypes, derivedRules: (source?.derived ?? []).map((rule) => rule.id) };
}

function effectOf(rule: SourceModel['styleRules'][number]): StyleEffect {
  const { effect } = rule;
  if (effect.kind === 'icon') return { icon: effect.icon };
  if (effect.kind === 'size') return { size: effect.size };
  return effect.kind === 'badge' ? { badge: effect.tone } : { color: effect.tone };
}

export function buildSourceProfile(source: SourceModel): SourceProfile {
  return {
    sourceId: source.id,
    synthetic: source.synthetic,
    vocabulary: { caseRef: source.vocabulary.caseRef ?? null },
    entityTypes: source.entities.map((entity) => ({
      type: entity.type,
      label: entity.label,
      ...(entity.description === undefined ? {} : { description: entity.description }),
      keyed: isKeyed(entity),
      stableIdProperty: entity.stableId,
      displayName: entity.display.name ?? entity.label,
      icon: entity.display.icon,
      title: entity.title,
      titleUsesPii: entity.titleUsesPii,
      keyProperties: [...entity.display.keyProperties],
      stateProperty: entity.display.stateProperty ?? null,
      searchable: [...entity.search],
      filterable: [...entity.filterable],
      filterKinds: filterKindsOf(entity.filterable, entity.kinds),
      ...(entity.propertyDisplay === undefined ? {} : { propertyDisplay: entity.propertyDisplay }),
      sortable: [...(entity.sortable ?? [])],
      pii: [...entity.pii],
      properties: entityProjection(entity),
      recordLink: entity.link === undefined ? 'none' : isKeyed(entity) ? 'unmasked' : 'always',
    })),
    relationshipTypes: source.relationships.map((relationship) => ({
      type: relationship.type,
      from: relationship.from,
      to: relationship.to,
      ...(relationship.description === undefined ? {} : { description: relationship.description }),
      aggregate: relationship.aggregate,
      observedAt: relationship.observedAt ?? null,
      stableIdProperty: relationship.stableId ?? null,
      filterable: [...relationship.filterable],
      filterKinds: filterKindsOf(relationship.filterable, relationship.kinds),
      ...(relationship.propertyDisplay === undefined ? {} : { propertyDisplay: relationship.propertyDisplay }),
      sortable: [...(relationship.sortable ?? [])],
      evidence: [...relationship.evidence],
      properties: relationshipProjection(relationship),
      recordLink: relationship.evidenceLink !== undefined && !relationship.aggregate,
    })),
    derivedRules: source.derived.map((rule) => ({ id: rule.id, from: rule.from, to: rule.to, via: [...rule.via], ruleVersion: rule.ruleVersion })),
    presets: presetProfilesOf(source),
    styleRules: source.styleRules.map((rule) => ({ id: rule.id, label: rule.label, appliesTo: rule.appliesTo, effect: effectOf(rule), condition: conditionText(rule) })),
    mappingExcerpt: mappingExcerptOf(source),
  };
}
