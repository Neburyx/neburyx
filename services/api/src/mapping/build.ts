import { resolveRetention } from './retention.js';
import { PRESET_TEMPLATES, type FilterKind, type PresetTemplate, MAX_SENSITIVE_FIELD_KEY, MAX_SENSITIVE_FIELD_KEYS } from '@neburyx/contracts';
import { declaredLimitsOf, resolveBudgets } from './budgets.js';
import { hashSource } from './hash.js';
import { checkLink } from './links.js';
import { entityProjection, relationshipProjection } from './projection.js';
import { buildStyleRules } from './style-rules.js';
import { buildTypeRules } from './type-rules.js';
import {
  MAX_EVIDENCE_PROPERTIES,
  MAX_FACET_PROBES,
  MAX_REFERENCE_PROPERTIES,
  MAX_SEARCH_PROPERTIES,
  type AnalysisUnit,
  type BuiltInDefinitionModel,
  type DerivedRuleModel,
  type EntityModel,
  type EntityScreening,
  type IntermediaryModel,
  type MappingModel,
  type PatternOrderEntry,
  type PresetModel,
  type PropertyDisplayModel,
  type RelationshipAnalysis,
  type RelationshipModel,
  type SourceModel,
} from './model.js';
import type { RawDerivedRule, RawEntity, RawMappingFile, RawPatternEntry, RawPreset, RawRelationship, RawSource } from './schema.js';
import { patternDefinitionSchema, patternProblemsOf } from '@neburyx/contracts';
import { validatePattern } from '../patterns/validate.js';

export interface BuildIssue {
  readonly segments: readonly (string | number)[];
  readonly reason: string;
}

function kindsOf(raw: { readonly kinds?: Readonly<Record<string, FilterKind>> }, allowed: readonly string[], path: readonly (string | number)[], report: Report): { readonly kinds?: Readonly<Record<string, FilterKind>> } {
  const entries = Object.entries(raw.kinds ?? {});
  if (entries.length === 0) return {};
  for (const [property] of entries) {
    if (!allowed.includes(property)) report([...path, 'kinds', property], `declares a kind for ${property}, which is not a filterable property of this type`);
  }
  return { kinds: Object.fromEntries(entries) };
}

function propertyDisplayOf(raw: { readonly property_display?: Readonly<Record<string, { readonly label?: string | undefined; readonly unit?: string | undefined }>> }, allowed: readonly string[], path: readonly (string | number)[], report: Report): { readonly propertyDisplay?: Readonly<Record<string, PropertyDisplayModel>> } {
  const entries = Object.entries(raw.property_display ?? {});
  if (entries.length === 0) return {};
  const built = new Map<string, PropertyDisplayModel>();
  for (const [property, shown] of entries) {
    if (!allowed.includes(property)) report([...path, 'property_display', property], `names ${property}, which is not a property of this type`);
    else if (shown.label === undefined && shown.unit === undefined) report([...path, 'property_display', property], 'gives neither a label nor a unit');
    else built.set(property, { ...(shown.label === undefined ? {} : { label: shown.label }), ...(shown.unit === undefined ? {} : { unit: shown.unit }) });
  }
  return built.size === 0 ? {} : { propertyDisplay: Object.fromEntries(built) };
}

type Report = (segments: readonly (string | number)[], reason: string) => void;

const MAX_DEFAULT_KEY_PROPERTIES = 3;
const MIN_VIA_LENGTH = 3;
const TITLE_PLACEHOLDER = /\{([^{}]*)\}/g;

/** The binding every preset template has: the entity type a run of the preset starts from. */
export const PRESET_ANCHOR_BINDING = 'anchor';

export const PRESET_BINDINGS: Readonly<Record<PresetTemplate, readonly { readonly key: string; readonly mapped: 'entity' | 'relationship' }[]>> = {
  'shared-attribute': [
    { key: PRESET_ANCHOR_BINDING, mapped: 'entity' },
    { key: 'attribute', mapped: 'entity' },
    { key: 'via', mapped: 'relationship' },
  ],
  'linked-entities': [
    { key: PRESET_ANCHOR_BINDING, mapped: 'entity' },
    { key: 'target', mapped: 'entity' },
    { key: 'via', mapped: 'relationship' },
  ],
};

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function defaultKeyProperties(
  stableId: string,
  search: readonly string[],
  filterable: readonly string[],
  pii: readonly string[],
): string[] {
  return unique([stableId, ...search, ...filterable])
    .filter((property) => !pii.includes(property))
    .slice(0, MAX_DEFAULT_KEY_PROPERTIES);
}

function parseTitle(title: string): { readonly properties: string[] } | { readonly problem: string } {
  const properties: string[] = [];
  for (const match of title.matchAll(TITLE_PLACEHOLDER)) {
    const property = match[1] ?? '';
    if (property === '') return { problem: 'has an empty placeholder' };
    properties.push(property);
  }
  if (/[{}]/.test(title.replace(TITLE_PLACEHOLDER, ''))) return { problem: 'has an unbalanced or nested placeholder' };
  return { properties: unique(properties) };
}

function buildEntity(raw: RawEntity, path: readonly (string | number)[], report: Report): EntityModel {
  const search = raw.search ?? [];
  search.forEach((property, index) => {
    if (search.indexOf(property) !== index) report([...path, 'search', index], `lists ${property} more than once`);
  });
  const reference = raw.reference ?? [];
  reference.forEach((property, index) => {
    if (reference.indexOf(property) !== index) report([...path, 'reference', index], `lists ${property} more than once`);
  });
  const piiEntries = raw.pii ?? [];
  const pii = piiEntries.map((entry) => entry.property);
  const piiClasses = Object.fromEntries(piiEntries.flatMap((entry) => (entry.class === undefined ? [] : [[entry.property, entry.class] as const])));
  const filterable = raw.filterable ?? [];
  pii.forEach((property, index) => {
    if (pii.indexOf(property) !== index) report([...path, 'pii', index], `lists ${property} more than once`);
  });

  const title = raw.title ?? `{${raw.stable_id}}`;
  const parsedTitle = raw.title === undefined ? { properties: [raw.stable_id] } : parseTitle(raw.title);
  if ('problem' in parsedTitle) report([...path, 'title'], parsedTitle.problem);
  const titleProperties = 'properties' in parsedTitle ? parsedTitle.properties : [];

  const defaultKeys = defaultKeyProperties(raw.stable_id, search, filterable, pii);
  const display: EntityModel['display'] = {
    ...(raw.display?.name === undefined ? {} : { name: raw.display.name }),
    icon: raw.display?.icon ?? 'generic',
    keyProperties: raw.display?.key_properties ?? defaultKeys,
    ...(raw.display?.state_property === undefined ? {} : { stateProperty: raw.display.state_property }),
  };
  return {
    type: raw.type,
    label: raw.label,
    ...(raw.description === undefined ? {} : { description: raw.description }),
    stableId: raw.stable_id,
    title,
    titleProperties,
    titleUsesPii: titleProperties.some((property) => pii.includes(property)),
    search,
    reference,
    pii,
    ...(Object.keys(piiClasses).length === 0 ? {} : { piiClasses }),
    filterable,
    ...kindsOf(raw, filterable, path, report),
    ...propertyDisplayOf(raw, entityProjection({ stableId: raw.stable_id, titleProperties, search, reference, pii, filterable, display }), path, report),
    ...((raw.sortable ?? []).length === 0 ? {} : { sortable: [...(raw.sortable ?? [])] }),
    ...((raw.degree ?? []).length === 0 ? {} : { degree: (raw.degree ?? []).map((entry) => ({ type: entry.type, direction: entry.direction, property: entry.property, ...(entry.observed_at === undefined ? {} : { observedAt: entry.observed_at }) })) }),
    ...(raw.analysis_role === undefined ? {} : { analysisRole: raw.analysis_role }),
    ...(raw.identifier_value_property === undefined ? {} : { identifierValueProperty: raw.identifier_value_property }),
    ...(raw.intermediary === undefined ? {} : { intermediary: intermediaryOf(raw.intermediary) }),
    ...screeningOf(raw, entityProjection({ stableId: raw.stable_id, titleProperties, search, reference, pii, filterable, display }), path, report),
    ...linkOf(raw, path, report),
    display,
  };
}

function intermediaryOf(raw: NonNullable<RawEntity['intermediary']>): IntermediaryModel {
  const unit: AnalysisUnit | undefined = raw.unit !== undefined ? { kind: 'text', text: raw.unit } : raw.unit_property !== undefined ? { kind: 'property', property: raw.unit_property } : undefined;
  return {
    firstLeg: raw.first_leg,
    secondLeg: raw.second_leg,
    ...(raw.value_property === undefined ? {} : { valueProperty: raw.value_property }),
    ...(raw.time_property === undefined ? {} : { timeProperty: raw.time_property }),
    ...(unit === undefined ? {} : { unit }),
  };
}

/** The checks of the roles of an entity type that need the whole source: its legs are relationship types of the source, and its properties are ones its projection reads. */
function checkEntityRoles(raw: RawEntity, built: EntityModel, relationships: readonly RawRelationship[], path: readonly (string | number)[], report: Report): void {
  const declared = [raw.analysis_role, raw.intermediary === undefined ? undefined : 'intermediary'].filter((role) => role !== undefined);
  if (declared.length > 1) report([...path, raw.intermediary === undefined ? 'analysis_role' : 'intermediary'], `entity type ${raw.type} declares more than one role (${declared.join(', ')}): give it one`);
  const read = entityProjection(built);
  if (raw.identifier_value_property !== undefined) {
    if (raw.analysis_role !== 'identifier') report([...path, 'identifier_value_property'], `is set on entity type ${raw.type}, which is not an identifier: set analysis_role: identifier or remove it`);
    else if (!read.includes(raw.identifier_value_property)) report([...path, 'identifier_value_property'], `names ${raw.identifier_value_property}, which entity type ${raw.type} does not read: add it to the entity type's search, reference, pii or filterable list`);
  }
  const link = raw.intermediary;
  if (link === undefined) return;
  const at = [...path, 'intermediary'];
  if (link.first_leg === link.second_leg) report([...at, 'second_leg'], `is the same relationship type as first_leg (${link.first_leg}): the two legs must differ`);
  const legs: readonly (readonly ['first_leg' | 'second_leg', string])[] = [['first_leg', link.first_leg], ['second_leg', link.second_leg]];
  for (const [key, type] of legs) {
    const leg = relationships.find((candidate) => candidate.type === type);
    if (leg === undefined) report([...at, key], `names ${type}, which is not a relationship type of this source`);
    else if (leg.stable_id === undefined) report([...at, key], `names ${type}, which has no stable_id: a leg must be a stored relationship`);
    else if (key === 'first_leg' && leg.to !== raw.type) report([...at, key], `names ${type}, which ends at ${leg.to}, not at entity type ${raw.type}`);
    else if (key === 'second_leg' && leg.from !== raw.type) report([...at, key], `names ${type}, which starts at ${leg.from}, not at entity type ${raw.type}`);
  }
  if (Object.values({ v: link.value_property, t: link.time_property, u: link.unit, p: link.unit_property }).every((member) => member === undefined)) {
    return;
  }
  if (link.unit !== undefined && link.unit_property !== undefined) report([...at, 'unit'], 'is given together with unit_property: give one of them');
  if ((link.unit !== undefined || link.unit_property !== undefined) && link.value_property === undefined) report([...at, link.unit !== undefined ? 'unit' : 'unit_property'], 'needs a value_property, because a unit belongs to a value');
  const seen = new Map<string, string>();
  for (const key of ANALYSIS_PROPERTY_KEYS) {
    const named = link[key];
    if (named === undefined) continue;
    const earlier = seen.get(named);
    if (named === raw.stable_id) report([...at, key], `is the stable_id property of entity type ${raw.type}, which cannot be its ${key}`);
    else if (earlier !== undefined) report([...at, key], `is the same property as ${earlier}, so the two roles cannot share it`);
    else if (!read.includes(named)) report([...at, key], `names ${named}, which entity type ${raw.type} does not read: add it to the entity type's search, reference, pii or filterable list`);
    seen.set(named, key);
  }
}

function screeningOf(raw: RawEntity, read: readonly string[], path: readonly (string | number)[], report: Report): { readonly screening?: EntityScreening } {
  const block = raw.screening;
  if (block === undefined) return {};
  const at = [...path, 'screening'];
  const names = block.names ?? [];
  const identifiers = block.identifiers ?? [];
  if (names.length === 0 && identifiers.length === 0) report(at, 'names no property: give names or identifiers');
  const seen = new Map<string, string>();
  const check = (property: string, key: string, place: readonly (string | number)[]): void => {
    const earlier = seen.get(property);
    if (earlier !== undefined) report(place, `names ${property} more than once (also in ${earlier})`);
    else if (!read.includes(property)) report(place, `names ${property}, which entity type ${raw.type} does not read: add it to the type's search, reference, pii or filterable list`);
    seen.set(property, key);
  };
  names.forEach((property, index) => check(property, `names[${index}]`, [...at, 'names', index]));
  identifiers.forEach((entry, index) => check(entry.property, `identifiers[${index}]`, [...at, 'identifiers', index, 'property']));
  return { screening: { names: [...names], identifiers: identifiers.map((entry) => ({ property: entry.property, kind: entry.kind })) } };
}

function linkOf(raw: RawEntity, path: readonly (string | number)[], report: Report): { readonly link?: EntityModel['link'] } {
  if (raw.link === undefined) {
    if (raw.link_carries_value !== undefined) report([...path, 'link_carries_value'], 'is set on a type with no link');
    return {};
  }
  const pii = (raw.pii ?? []).map((entry) => entry.property);
  const keyed = pii.includes(raw.stable_id);
  const carries = raw.link_carries_value === true;
  if (raw.link_carries_value !== undefined && !keyed) report([...path, 'link_carries_value'], 'is set on a type whose stable ID is not a personal-data property');
  const check = checkLink(raw.link, {
    kind: 'entity',
    allowed: [raw.stable_id],
    allowedDescription: 'the stable ID property',
    piiProperties: keyed && carries ? pii.filter((property) => property !== raw.stable_id) : pii,
  });
  if (check.status === 'valid') return { link: keyed && carries ? { ...check.link, carriesValue: true } : check.link };
  for (const reason of check.reasons) {
    report([...path, 'link'], keyed && !carries && reason.includes('marked pii') ? `${reason}; set link_carries_value: true to put the value itself in the link, which is built only while masking is off` : reason);
  }
  return {};
}

function buildRelationship(raw: RawRelationship, path: readonly (string | number)[], entityTypes: ReadonlySet<string>, report: Report): RelationshipModel {
  for (const end of ['from', 'to'] as const) {
    if (!entityTypes.has(raw[end])) report([...path, end], `names ${raw[end]}, which is not an entity type of this source`);
  }
  const evidence = raw.evidence ?? [];
  let evidenceLink: RelationshipModel['evidenceLink'];
  if (raw.evidence_link !== undefined) {
    const check = evidence.length === 0
      ? ({ status: 'invalid', reasons: ['needs an evidence list'] } as const)
      : checkLink(raw.evidence_link, {
          kind: 'evidence',
          allowed: evidence,
          allowedDescription: 'one of the evidence properties',
          piiProperties: [],
        });
    if (check.status === 'valid') evidenceLink = check.link;
    else for (const reason of check.reasons) report([...path, 'evidence_link'], reason);
  }
  if (raw.analysis !== undefined) checkAnalysis(raw, raw.analysis, path, report);
  return {
    type: raw.type,
    from: raw.from,
    to: raw.to,
    ...(raw.description === undefined ? {} : { description: raw.description }),
    ...(raw.stable_id === undefined ? {} : { stableId: raw.stable_id }),
    aggregate: raw.stable_id === undefined,
    ...(raw.observed_at === undefined ? {} : { observedAt: raw.observed_at }),
    evidence,
    filterable: raw.filterable ?? [],
    ...kindsOf(raw, [...(raw.filterable ?? []), ...(raw.observed_at === undefined ? [] : [raw.observed_at])], path, report),
    ...propertyDisplayOf(raw, relationshipProjection({ ...(raw.stable_id === undefined ? {} : { stableId: raw.stable_id }), ...(raw.observed_at === undefined ? {} : { observedAt: raw.observed_at }), evidence, filterable: raw.filterable ?? [] }), path, report),
    ...((raw.sortable ?? []).length === 0 ? {} : { sortable: [...(raw.sortable ?? [])] }),
    ...(evidenceLink === undefined ? {} : { evidenceLink }),
    ...(raw.analysis === undefined ? {} : { analysis: analysisOf(raw.analysis) }),
  };
}

const ANALYSIS_PROPERTY_KEYS = ['value_property', 'time_property', 'unit_property'] as const;

function checkAnalysis(raw: RawRelationship, analysis: NonNullable<RawRelationship['analysis']>, path: readonly (string | number)[], report: Report): void {
  const at = [...path, 'analysis'];
  if (Object.values(analysis).every((member) => member === undefined)) report(at, 'names no role: give value_property, time_property or a unit');
  if (analysis.unit !== undefined && analysis.unit_property !== undefined) report([...at, 'unit'], 'is given together with unit_property: give one of them');
  if ((analysis.unit !== undefined || analysis.unit_property !== undefined) && analysis.value_property === undefined) report([...at, analysis.unit !== undefined ? 'unit' : 'unit_property'], 'needs a value_property, because a unit belongs to a value');
  const read = relationshipProjection({ ...(raw.stable_id === undefined ? {} : { stableId: raw.stable_id }), ...(raw.observed_at === undefined ? {} : { observedAt: raw.observed_at }), evidence: raw.evidence ?? [], filterable: raw.filterable ?? [] });
  const seen = new Map<string, string>();
  for (const key of ANALYSIS_PROPERTY_KEYS) {
    const named = analysis[key];
    if (named === undefined) continue;
    const earlier = seen.get(named);
    if (named === raw.stable_id) report([...at, key], `is the stable_id property of relationship type ${raw.type}, which cannot be its ${key}`);
    else if (earlier !== undefined) report([...at, key], `is the same property as ${earlier}, so the two roles cannot share it`);
    else if (!read.includes(named)) report([...at, key], `names ${named}, which relationship type ${raw.type} does not read: add it to the relationship type's evidence or filterable list`);
    seen.set(named, key);
  }
}

function analysisOf(raw: NonNullable<RawRelationship['analysis']>): RelationshipAnalysis {
  const unit: AnalysisUnit | undefined = raw.unit !== undefined ? { kind: 'text', text: raw.unit } : raw.unit_property !== undefined ? { kind: 'property', property: raw.unit_property } : undefined;
  return {
    ...(raw.value_property === undefined ? {} : { valueProperty: raw.value_property }),
    ...(raw.time_property === undefined ? {} : { timeProperty: raw.time_property }),
    ...(unit === undefined ? {} : { unit }),
  };
}

function buildDerived(
  raw: RawDerivedRule,
  path: readonly (string | number)[],
  entityTypes: ReadonlySet<string>,
  relationshipTypes: ReadonlySet<string>,
  report: Report,
): DerivedRuleModel {
  for (const end of ['from', 'to'] as const) {
    if (!entityTypes.has(raw[end])) report([...path, end], `names ${raw[end]}, which is not an entity type of this source`);
  }
  if (raw.via.length < MIN_VIA_LENGTH || raw.via.length % 2 === 0) {
    report([...path, 'via'], 'needs an odd number of entries, at least three: relationship type, entity type, relationship type');
  }
  raw.via.forEach((entry, index) => {
    const isRelationship = index % 2 === 0;
    const known = isRelationship ? relationshipTypes.has(entry) : entityTypes.has(entry);
    if (!known) report([...path, 'via', index], `names ${entry}, which is not ${isRelationship ? 'a relationship' : 'an entity'} type of this source`);
  });
  return {
    id: raw.id,
    from: raw.from,
    to: raw.to,
    via: raw.via,
    ruleVersion: raw.rule_version,
    ...(raw.stop_list_property === undefined ? {} : { stopListProperty: raw.stop_list_property }),
  };
}

function buildPreset(
  raw: RawPreset,
  path: readonly (string | number)[],
  entityTypes: ReadonlySet<string>,
  relationshipTypes: ReadonlySet<string>,
  report: Report,
): PresetModel {
  if (PRESET_TEMPLATES.some((template) => template === raw.id)) report([...path, 'id'], 'names a template a pattern can bind, which a pattern may not use as its ID');
  const required = PRESET_BINDINGS[raw.template];
  const requiredKeys = required.map((binding) => binding.key);
  for (const binding of required) {
    const value = raw.bind[binding.key];
    if (value === undefined) {
      report([...path, 'bind'], `is missing ${binding.key}`);
      continue;
    }
    const mapped = binding.mapped === 'entity' ? entityTypes : relationshipTypes;
    if (!mapped.has(value)) report([...path, 'bind', binding.key], `names ${value}, which is not ${binding.mapped === 'entity' ? 'an entity' : 'a relationship'} type of this source`);
  }
  for (const key of Object.keys(raw.bind)) {
    if (!requiredKeys.includes(key)) report([...path, 'bind', key], `is not a binding of ${raw.template}`);
  }
  return { id: raw.id, name: raw.name, template: raw.template, bind: raw.bind, labels: raw.labels ?? Object.create(null) };
}

/** A built-in definition: checked as a saved definition is, against this source's own types, relationships and budgets; a problem is named by its code and path in the definition, never by a value. */
function buildDefinition(raw: RawPatternEntry, path: readonly (string | number)[], model: Omit<SourceModel, 'configHash'>, report: Report): BuiltInDefinitionModel | undefined {
  if (PRESET_TEMPLATES.some((template) => template === raw.id)) report([...path, 'id'], 'names a template a pattern can bind, which a pattern may not use as its ID');
  const shape = patternProblemsOf(raw.definition);
  const problems = shape.length > 0 ? shape : validatePattern(raw.definition, { ...model, configHash: '' });
  if (problems.length > 0) {
    for (const problem of problems) report([...path, 'definition', ...problem.path], `is not acceptable: ${problem.code}`);
    return undefined;
  }
  return {
    id: raw.id,
    name: raw.name,
    definition: patternDefinitionSchema.parse(raw.definition),
    ...(raw.description === undefined ? {} : { description: raw.description }),
    ...(raw.group === undefined ? {} : { group: raw.group }),
    ...(raw.tag === undefined ? {} : { tag: raw.tag }),
  };
}

function reportDuplicates<T>(
  items: readonly T[],
  keyOf: (item: T) => readonly string[],
  pathOf: (index: number) => readonly (string | number)[],
  noun: string,
  report: Report,
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const parts = keyOf(item);
    const key = JSON.stringify(parts);
    if (seen.has(key)) report(pathOf(index), `repeats ${noun} ${parts.join(' ')}`);
    seen.add(key);
  });
}

/**
 * Each degree entry names a pair the entity has in the mapping, once, and a property that is neither a `pii` property of the entity nor the `stable_id` of any entity type: a node may carry the labels of two types,
 * so a number kept in another type's `stable_id` would be read back as its reference by a person who is given no degree property.
 */
function checkDegree(entity: RawEntity, path: readonly (string | number)[], rows: readonly RawRelationship[], entities: readonly RawEntity[], report: Report): void {
  const otherTypeKnownBy = (property: string): string | undefined => entities.find((other) => other.type !== entity.type && other.stable_id === property)?.type;
  const pairs = rows.flatMap((row) => [...(row.from === entity.type ? [{ relationshipType: row.type, direction: 'out' }] : []), ...(row.to === entity.type ? [{ relationshipType: row.type, direction: 'in' }] : [])]);
  const pii = (entity.pii ?? []).map((entry) => entry.property);
  const seen = new Set<string>();
  (entity.degree ?? []).forEach((entry, index) => {
    const at = [...path, index];
    const named = `${entry.type} ${entry.direction}`;
    if (!pairs.some((pair) => pair.relationshipType === entry.type && pair.direction === entry.direction)) report(at, `names ${named}, which is not a relationship of entity type ${entity.type} in this source`);
    if (seen.has(named)) report(at, `repeats ${named}`);
    seen.add(named);
    const keyed = otherTypeKnownBy(entry.property);
    if (entry.property === entity.stable_id) report([...at, 'property'], `is the stable ID property of entity type ${entity.type}, which is not a degree`);
    else if (keyed !== undefined) report([...at, 'property'], `names ${entry.property}, the stable ID property of entity type ${keyed}, so it cannot be a degree of entity type ${entity.type}: one node can carry both labels`);
    if (pii.includes(entry.property)) report([...at, 'property'], `is a personal-data property of entity type ${entity.type}, which is not a degree`);
    if (entry.observed_at === undefined) return;
    if (entry.observed_at === entry.property) report([...at, 'observed_at'], `is the same property as the degree, which cannot also be its date`);
    const datedBy = otherTypeKnownBy(entry.observed_at);
    if (entry.observed_at === entity.stable_id) report([...at, 'observed_at'], `is the stable ID property of entity type ${entity.type}, which is not a date`);
    else if (datedBy !== undefined) report([...at, 'observed_at'], `names ${entry.observed_at}, the stable ID property of entity type ${datedBy}, so it cannot be the date of a degree of entity type ${entity.type}: one node can carry both labels`);
    if (pii.includes(entry.observed_at)) report([...at, 'observed_at'], `is a personal-data property of entity type ${entity.type}, which is not a date`);
  });
}

function buildSource(raw: RawSource, index: number, report: Report): SourceModel {
  const base = ['sources', index] as const;
  const rawRelationships = raw.relationships ?? [];
  const rawDerived = raw.derived ?? [];
  const rawEntries = raw.patterns ?? [];
  const rawPresets: { readonly entry: RawPreset; readonly index: number }[] = [];
  const rawDefinitions: { readonly entry: RawPatternEntry; readonly index: number }[] = [];
  rawEntries.forEach((entry, index) => {
    if (entry.definition !== undefined) {
      if (entry.template !== undefined || entry.bind !== undefined || entry.labels !== undefined) report([...base, 'patterns', index], 'has a definition and also a template, bind or labels: a pattern is one or the other');
      else rawDefinitions.push({ entry, index });
      return;
    }
    if (entry.description !== undefined || entry.group !== undefined || entry.tag !== undefined) report([...base, 'patterns', index], 'has a description, group or tag, which only a pattern with a definition has');
    if (entry.template === undefined || entry.bind === undefined) report([...base, 'patterns', index], 'needs a template and bind, or a definition');
    else rawPresets.push({ entry: { id: entry.id, name: entry.name, template: entry.template, bind: entry.bind, ...(entry.labels === undefined ? {} : { labels: entry.labels }) }, index });
  });
  const entityTypes = new Set(raw.entities.map((entity) => entity.type));
  const relationshipTypes = new Set(rawRelationships.map((relationship) => relationship.type));

  reportDuplicates(raw.entities, (entity) => [entity.type], (i) => [...base, 'entities', i, 'type'], 'entity type', report);
  reportDuplicates(rawRelationships, (r) => [r.type, 'from', r.from, 'to', r.to], (i) => [...base, 'relationships', i, 'type'], 'relationship', report);
  reportDuplicates(rawDerived, (rule) => [rule.id], (i) => [...base, 'derived', i, 'id'], 'derived rule', report);
  reportDuplicates(rawEntries, (entry) => [entry.id], (i) => [...base, 'patterns', i, 'id'], 'pattern', report);

  for (const [entityIndex, entity] of raw.entities.entries()) checkDegree(entity, [...base, 'entities', entityIndex, 'degree'], rawRelationships, raw.entities, report);

  const searchProperties = raw.entities.reduce((total, entity) => total + new Set(entity.search ?? []).size, 0);
  if (searchProperties > MAX_SEARCH_PROPERTIES) report([...base, 'entities'], `list ${searchProperties} search properties in all, more than the ${MAX_SEARCH_PROPERTIES} a search can read`);
  const referenceProperties = raw.entities.reduce((total, entity) => total + new Set(entity.reference ?? []).size, 0);
  if (referenceProperties > MAX_REFERENCE_PROPERTIES) report([...base, 'entities'], `list ${referenceProperties} reference properties in all, more than the ${MAX_REFERENCE_PROPERTIES} a search can read`);

  const evidenceProperties = rawRelationships.reduce((total, relationship) => total + new Set(relationship.evidence ?? []).size, 0);
  if (evidenceProperties > MAX_EVIDENCE_PROPERTIES) report([...base, 'relationships'], `list ${evidenceProperties} evidence properties in all on relationships, more than the ${MAX_EVIDENCE_PROPERTIES} a search can read`);

  const searchedTypes = raw.entities.filter((entity) => (entity.search ?? []).length > 0 || (entity.reference ?? []).length > 0).length;
  const modes = (raw.entities.some((entity) => (entity.search ?? []).length > 0) ? 1 : 0) + (raw.entities.some((entity) => (entity.reference ?? []).length > 0) ? 1 : 0) + (evidenceProperties > 0 ? 1 : 0);
  const probes = searchedTypes + modes + (searchedTypes > 0 ? 1 : 0);
  if (probes > MAX_FACET_PROBES) {
    report(
      [...base, 'entities'],
      `have ${searchedTypes} entity types with a search or reference property, which needs ${probes} facet counts, more than the ${MAX_FACET_PROBES} one search can count; give search or reference properties to fewer entity types (an entity type with none is not counted)`,
    );
  }

  if (raw.demo_case !== undefined) {
    if (raw.synthetic !== true) report([...base, 'demo_case'], 'needs synthetic: true on the source');
    if (!entityTypes.has(raw.demo_case.entity.type)) report([...base, 'demo_case', 'entity', 'type'], 'is not an entity type of this source');
  }

  const budgets = resolveBudgets(raw.budgets);
  const defaultPage = raw.budgets?.default_page ?? Math.min(budgets.defaultPage, budgets.maxPage);
  if (raw.budgets?.default_page !== undefined && raw.budgets.default_page > budgets.maxPage) {
    report([...base, 'budgets', 'default_page'], `is above max_page (${budgets.maxPage})`);
  }

  const entities = raw.entities.map((entity, i) => buildEntity(entity, [...base, 'entities', i], report));
  // refused here, or every reveal of the source would fail when its record is written
  const sensitive = entities.flatMap((entity) => entity.pii.map((property) => `${entity.type}.${property}`));
  if (sensitive.length > MAX_SENSITIVE_FIELD_KEYS) report([...base, 'entities'], `mark ${sensitive.length} properties pii: a source may mark at most ${MAX_SENSITIVE_FIELD_KEYS}`);
  if (sensitive.some((key) => key.length > MAX_SENSITIVE_FIELD_KEY)) report([...base, 'entities'], `name a pii property whose type and property names are longer than ${MAX_SENSITIVE_FIELD_KEY - 1} characters together`);
  raw.entities.forEach((entity, i) => {
    const built = entities[i];
    if (built !== undefined) checkEntityRoles(entity, built, rawRelationships, [...base, 'entities', i], report);
  });
  const model: Omit<SourceModel, 'configHash'> = {
    id: raw.id,
    uri: raw.uri,
    database: raw.database,
    auth: { usernameEnv: raw.auth.username_env, passwordEnv: raw.auth.password_env },
    synthetic: raw.synthetic ?? false,
    ...(raw.demo_case === undefined ? {} : { demoCase: { entityType: raw.demo_case.entity.type, stableId: raw.demo_case.entity.id, caseRef: raw.demo_case.case_ref } }),
    budgets: { ...budgets, defaultPage },
    vocabulary: raw.vocabulary?.case_ref === undefined ? {} : { caseRef: raw.vocabulary.case_ref },
    entities,
    relationships: rawRelationships.map((r, i) => buildRelationship(r, [...base, 'relationships', i], entityTypes, report)),
    derived: rawDerived.map((rule, i) => buildDerived(rule, [...base, 'derived', i], entityTypes, relationshipTypes, report)),
    presets: rawPresets.map(({ entry, index }) => buildPreset(entry, [...base, 'patterns', index], entityTypes, relationshipTypes, report)),
    styleRules: buildStyleRules(raw.style_rules ?? [], entities, relationshipTypes, new Map(entities.map((entity) => [entity.type, entityProjection(entity)])), [...base, 'style_rules'], report),
  };
  const builtIn = rawDefinitions.flatMap(({ entry, index }) => {
    const built = buildDefinition(entry, [...base, 'patterns', index], model, report);
    return built === undefined ? [] : [built];
  });
  const withDefinitions = builtIn.length === 0 ? model : { ...model, builtInDefinitions: builtIn };
  // the pack's own order of its patterns across the two forms, kept beside the hash so a mapping's hash is what it was
  const built = new Set(builtIn.map((definition) => definition.id));
  const patternOrder = rawEntries.flatMap((entry, index): PatternOrderEntry[] => {
    if (rawDefinitions.some((each) => each.index === index)) return built.has(entry.id) ? [{ form: 'definition', id: entry.id }] : [];
    return rawPresets.some((each) => each.index === index) ? [{ form: 'preset', id: entry.id }] : [];
  });
  // beside the hash too: what the file sets is not a change of what a read is held to while nothing else holds it
  const declaredLimits = declaredLimitsOf(raw.budgets);
  return { ...withDefinitions, configHash: hashSource(withDefinitions), ...(builtIn.length === 0 || model.presets.length === 0 ? {} : { patternOrder }), ...(declaredLimits.length === 0 ? {} : { declaredLimits }) };
}

function authOf({ sso, ...auth }: NonNullable<RawMappingFile['auth']>): NonNullable<MappingModel['auth']> {
  return { ...auth, ...(sso === undefined ? {} : { sso: { issuer: sso.issuer, clientId: sso.client_id, clientSecretEnv: sso.client_secret_env, ...(sso.scopes === undefined ? {} : { scopes: sso.scopes }), ...(sso.groups_claim === undefined ? {} : { groupsClaim: sso.groups_claim }), ...(sso.roles === undefined ? {} : { roles: sso.roles }) } }) };
}

export function buildMapping(raw: RawMappingFile): { readonly model: MappingModel } | { readonly issues: readonly BuildIssue[] } {
  const issues: BuildIssue[] = [];
  const report: Report = (segments, reason) => issues.push({ segments, reason });
  reportDuplicates(raw.sources, (source) => [source.id], (i) => ['sources', i, 'id'], 'source', report);
  const sources = raw.sources.map((source, index) => buildSource(source, index, report));
  const rules = sources.flatMap((source, index) => {
    const path = ['sources', index, 'hidden_types'];
    const found = buildTypeRules(raw.sources[index]?.hidden_types, { entities: source.entities, relationshipTypes: new Set(source.relationships.map((relationship) => relationship.type)) }, path, report);
    if (found === undefined) return [];
    if (raw.auth?.mode === undefined) report(path, 'needs a sign-in mode: set auth.mode, or remove the rule');
    return [[source.id, found] as const];
  });
  return issues.length > 0 ? { issues } : { model: { sources, ...(rules.length === 0 ? {} : { typeRules: Object.fromEntries(rules) }), retention: resolveRetention(raw.retention), ...(raw.ai === undefined ? {} : { ai: raw.ai }), ...(raw.auth === undefined ? {} : { auth: authOf(raw.auth) }), ...(raw.server === undefined ? {} : { server: raw.server }), ...(raw.links === undefined ? {} : { links: { secretEnv: raw.links.secret_env, ...(raw.links.require_signature === undefined ? {} : { requireSignature: raw.links.require_signature }) } }) } };
}
