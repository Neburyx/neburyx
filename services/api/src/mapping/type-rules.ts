import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { TypeRestrictionsOf } from '@neburyx/contracts';
import type { EntityModel, MappingModel, TypeRuleModel, TypeRulesModel } from './model.js';

export const RULE_ROLES = ['administrator', 'investigator', 'viewer'] as const;
const RULE_KEYS = ['entities', 'relationships'] as const;

const MAP_OF_ROLES = 'must be a map of roles';
const MAP_OF_LISTS = 'must be a map with entities or relationships';
const LIST_OF_NAMES = 'must be a list of type names';

/** The rule as written, shape checked and no more: the names are held to the source's mapping when the model is built. */
export type RawTypeRules = Readonly<Partial<Record<(typeof RULE_ROLES)[number], Readonly<Partial<Record<(typeof RULE_KEYS)[number], readonly string[]>>>>>>;

const isMap = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNameList = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((name) => typeof name === 'string' && name.length > 0);

/** `hidden_types` of a source. Every refusal says what to write instead, so the shape is checked by hand. */
export const typeRulesSchema = z.unknown().transform((value, context): RawTypeRules => {
  let refused = false;
  const refuse = (path: (string | number)[], message: string): void => {
    refused = true;
    context.addIssue({ code: 'custom', path, message, input: value });
  };
  const rules: Record<string, Record<string, readonly string[]>> = {};
  if (!isMap(value)) refuse([], MAP_OF_ROLES);
  else {
    for (const [role, rule] of Object.entries(value)) {
      if (!RULE_ROLES.some((known) => known === role)) refuse([role], 'is not a role: use administrator, investigator or viewer');
      else if (!isMap(rule)) refuse([role], MAP_OF_LISTS);
      else {
        const lists: Record<string, readonly string[]> = {};
        for (const [key, names] of Object.entries(rule)) {
          if (!RULE_KEYS.some((known) => known === key)) refuse([role, key], 'is not a key of a rule: use entities or relationships');
          else if (!isNameList(names)) refuse([role, key], LIST_OF_NAMES);
          else lists[key] = names;
        }
        rules[role] = lists;
      }
    }
  }
  return refused ? z.NEVER : rules;
});

/** The named entity types and every type that has the label of one of them: a label wins over a type, so a node that carries one is hidden, whatever else it is. */
export function hiddenByLabel(entities: readonly EntityModel[], named: readonly string[]): { readonly labels: ReadonlySet<string>; readonly types: ReadonlySet<string> } {
  const restricted = new Set(named);
  const labels = new Set(entities.filter((entity) => restricted.has(entity.type)).map((entity) => entity.label));
  return { labels, types: new Set(entities.filter((entity) => labels.has(entity.label)).map((entity) => entity.type)) };
}

type Report = (segments: readonly (string | number)[], reason: string) => void;

/** The rules of one source as the model holds them: only the roles that hide something. Undefined where none does. */
export function buildTypeRules(raw: RawTypeRules | undefined, declared: { readonly entities: readonly EntityModel[]; readonly relationshipTypes: ReadonlySet<string> }, path: readonly (string | number)[], report: Report): TypeRulesModel | undefined {
  const entityTypes = new Set(declared.entities.map((entity) => entity.type));
  const checked = (names: readonly string[], known: ReadonlySet<string>, at: readonly (string | number)[]): readonly string[] => {
    names.forEach((name, index) => {
      if (!known.has(name)) report([...at, index], "names a type this source's mapping does not declare");
      else if (names.indexOf(name) !== index) report([...at, index], 'is listed twice');
    });
    // sorted, so that the order of the names in the file changes nothing
    return [...names].sort();
  };
  const rules: Partial<Record<(typeof RULE_ROLES)[number], TypeRuleModel>> = {};
  for (const role of RULE_ROLES) {
    const written = raw?.[role];
    if (written === undefined) continue;
    const rule = {
      entities: checked(written.entities ?? [], entityTypes, [...path, role, 'entities']),
      relationships: checked(written.relationships ?? [], declared.relationshipTypes, [...path, role, 'relationships']),
    };
    if (hiddenByLabel(declared.entities, rule.entities).types.size === entityTypes.size) {
      report([...path, role], 'leaves this role no entity type to see (a type that shares a label with a hidden one is hidden too); revoke the grant instead');
    }
    if (rule.entities.length > 0 || rule.relationships.length > 0) rules[role] = rule;
  }
  return Object.keys(rules).length === 0 ? undefined : rules;
}

/** What a role's rule hides on a source, with all it takes with it. Every list is sorted, so that two rules that hide the same read the same. */
export interface EffectiveRule {
  readonly entities: readonly string[];
  readonly labels: readonly string[];
  readonly relationships: readonly string[];
}

/** The one definition of what a rule hides: the named entity types, every type that shares a label with one, the labels of those types and the named relationship types. */
export function effectiveRuleOf(entities: readonly EntityModel[], rule: TypeRuleModel): EffectiveRule {
  const { labels, types } = hiddenByLabel(entities, rule.entities);
  return { entities: [...types].sort(), labels: [...labels].sort(), relationships: [...rule.relationships].sort() };
}

/** Raised by a release that changes what the same facts hide, so that what was made before it counts as made under another rule. */
export const RULE_REVISION = 1;

/** What names a rule in a policy version: 16 hex digits of a keyed hash, so that the hidden names cannot be guessed from a version a person is sent. */
export function ruleDigestOf(key: Buffer, revision: number, hidden: EffectiveRule): string {
  return createHmac('sha256', key).update(JSON.stringify([revision, hidden.entities, hidden.labels, hidden.relationships])).digest('hex').slice(0, 16);
}

export type EffectiveRules = Readonly<Record<string, Readonly<Partial<Record<(typeof RULE_ROLES)[number], EffectiveRule>>>>>;

/** The effective rules of every source of a mapping that hides anything, by source and role; of one source where it is named. */
export function effectiveRulesOf(mapping: MappingModel, only?: string): EffectiveRules {
  const sources = only === undefined ? mapping.sources : mapping.sources.filter((source) => source.id === only);
  return Object.fromEntries(sources.flatMap((source) => {
    const rules = mapping.typeRules !== undefined && Object.hasOwn(mapping.typeRules, source.id) ? mapping.typeRules[source.id] : undefined;
    if (rules === undefined) return [];
    return [[source.id, Object.fromEntries(RULE_ROLES.flatMap((role) => (rules[role] === undefined ? [] : [[role, effectiveRuleOf(source.entities, rules[role])] as const])))] as const];
  }));
}

/** What the mapping hides from a role on a source. Read from the model at each call, so a live mapping answers with what the process holds now. */
export function typeRestrictionsIn(mapping: MappingModel): TypeRestrictionsOf {
  return (sourceId, role) => {
    const rules = mapping.typeRules;
    const rule = rules !== undefined && Object.hasOwn(rules, sourceId) ? rules[sourceId]?.[role] : undefined;
    const source = mapping.sources.find((each) => each.id === sourceId);
    if (rule === undefined || source === undefined) return undefined;
    const hidden = effectiveRuleOf(source.entities, rule);
    return { entityTypes: hidden.entities, relationshipTypes: hidden.relationships };
  };
}
