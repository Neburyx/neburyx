import { MAX_STABLE_ID_BYTES, type PiiClass } from '@neburyx/contracts';
import { isKeyed, type DegreeDeclaration, type SourceModel, type StyleRuleModel } from '../../mapping/model.js';
import { stopListPropertiesOf } from '../../mapping/roles.js';
import { entityProjection, relationshipProjection } from '../../mapping/projection.js';
import type { ReferenceKeys } from '../../reference/keys.js';

/** What the normalizer needs to know of one entity type of a source: how to recognise it, name it, and which properties of it are shown. */
export interface EntityNormalizer {
  readonly type: string;
  readonly label: string;
  readonly stableId: string;
  /** True when the stable ID property is also `pii`: the reference of a node of this type is a keyed token. */
  readonly keyed: boolean;
  readonly title: string;
  readonly titleProperties: readonly string[];
  /** The properties the mapping names for the type, in a fixed order: the projection list; any other property of a record is never shown. */
  readonly projection: readonly string[];
  /** The projected properties a node should have, so that one it lacks is reported as missing: the title placeholders and the key properties. */
  readonly expected: readonly string[];
  /** The properties the mapping marks `pii`, and the class of those that have one. */
  readonly pii: readonly string[];
  readonly piiClasses: Readonly<Record<string, PiiClass>>;
  /** The degree properties the mapping declares for the type, if any. */
  readonly degree?: readonly DegreeDeclaration[];
  /** The style rules of the type, in mapping order; absent when it has none. */
  readonly styleRules?: readonly StyleRuleModel[];
  /** The properties that put a record of the type on the mapping's stop list (`stopListPropertiesOf`); absent when no rule with a stop list passes through the type. */
  readonly stopList?: readonly string[];
}

/** One relationship row of the mapping: a type between two entity types, with the properties of it that are shown. */
export interface RelationshipNormalizer {
  readonly type: string;
  readonly from: string;
  readonly to: string;
  /** Present when the type has a `stable_id`: each relationship is then an edge of its own; without it all of one type between two entities are one aggregate edge. */
  readonly stableId?: string;
  readonly observedAt?: string;
  readonly evidence: readonly string[];
  /** The properties the mapping names for the relationship, in a fixed order; any other property is never shown. */
  readonly projection: readonly string[];
}

/** A derived rule: a link between two entities of the given types, found through the chain `via` (relationship type, entity type, relationship type, ...). */
export interface DerivedNormalizer {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly via: readonly string[];
  readonly version: number;
}

export interface NormalizeModel {
  /** The entity types of the source that a label maps to; two types may share a label. */
  readonly entitiesByLabel: ReadonlyMap<string, readonly EntityNormalizer[]>;
  readonly entitiesByType: ReadonlyMap<string, EntityNormalizer>;
  readonly relationships: readonly RelationshipNormalizer[];
  readonly derived: readonly DerivedNormalizer[];
  /** What no record of an answer may be; absent when nothing is hidden from the person. */
  readonly hidden?: { readonly labels: ReadonlySet<string>; readonly relationshipTypes: ReadonlySet<string> };
}

export const EMPTY_MODEL: NormalizeModel = { entitiesByLabel: new Map(), entitiesByType: new Map(), relationships: [], derived: [] };

/** What a template's `normalize` is given besides the rows: the source of the request, whether the page was cut, and the source's model. */
export interface NormalizeContext {
  readonly sourceId: string;
  /** True when the rows are not the whole answer (the read found more than the page). */
  readonly hasMore: boolean;
  readonly model: NormalizeModel;
  /** The page limit of the request, which a template that counts rows to a cap needs to check what the read gave. */
  readonly limit?: number;
  /** The cap of a bounded degree count, from the source's budgets. */
  readonly countCap?: number;
  /** The keys that make the reference tokens of keyed entity types; a result with a keyed node cannot be normalized without them. */
  readonly references?: ReferenceKeys;
  /** The validated parameters of the request. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** The source's `max_value_bytes`: a time or another text that stands for a value, longer than it, is never cut but left out; absent for a system read, which returns no value. Identifiers follow the fixed cap instead, see `fitsIdentifierCap`. */
  readonly maxValueBytes?: number;
  /** The stable IDs of types that are not keyed which the request itself named: the caller supplied them, so a read that returns one only echoes it, and the request's own size bounds that. */
  readonly suppliedIds?: ReadonlySet<string>;
}

/** A text that stands for a value (a time) is never cut: one over the bound is left out, since a part of it would read as another value. */
export function fitsValueBound(context: Pick<NormalizeContext, 'maxValueBytes'>, text: string): boolean {
  return context.maxValueBytes === undefined || Buffer.byteLength(text, 'utf8') <= context.maxValueBytes;
}

/** Identifiers are never cut: one over the fixed cap of the product (`MAX_STABLE_ID_BYTES`, whatever the source's value bound) is left out, since a part of it would name another record. */
export function fitsIdentifierCap(text: string): boolean {
  return Buffer.byteLength(text, 'utf8') <= MAX_STABLE_ID_BYTES;
}

/** Whether a stable ID a read returned can stand for its record: one within the fixed cap, or one the caller supplied in the request (an echo is bounded by the request, up to the largest value the contracts carry). An ID the source returned on its own, over the cap, never can. */
export function fitsIdentifier(context: Pick<NormalizeContext, 'suppliedIds'>, text: string): boolean {
  return fitsIdentifierCap(text) || context.suppliedIds?.has(text) === true;
}

const unique = (values: readonly string[]): string[] => [...new Set(values)];

/** `stopRules` are the derived rules whose stop lists apply, when the source given holds only some of them. */
export function normalizeModelOf(source: SourceModel, stopRules: SourceModel['derived'] = source.derived): NormalizeModel {
  const entitiesByLabel = new Map<string, EntityNormalizer[]>();
  const entitiesByType = new Map<string, EntityNormalizer>();
  const { styleRules } = source;
  const stopLists = stopListPropertiesOf(stopRules);
  for (const entity of source.entities) {
    const normalizer: EntityNormalizer = {
      type: entity.type,
      label: entity.label,
      stableId: entity.stableId,
      keyed: isKeyed(entity),
      title: entity.title,
      titleProperties: entity.titleProperties,
      projection: entityProjection(entity),
      expected: unique([...entity.titleProperties, ...entity.display.keyProperties]),
      pii: entity.pii,
      piiClasses: entity.piiClasses ?? {},
      ...(entity.degree === undefined ? {} : { degree: entity.degree }),
      ...(styleRules.some((rule) => rule.appliesTo === entity.type) ? { styleRules: styleRules.filter((rule) => rule.appliesTo === entity.type) } : {}),
      ...(stopLists.has(entity.type) ? { stopList: stopLists.get(entity.type) } : {}),
    };
    entitiesByLabel.set(entity.label, [...(entitiesByLabel.get(entity.label) ?? []), normalizer]);
    entitiesByType.set(entity.type, normalizer);
  }
  const relationships = source.relationships.map(
    (relationship): RelationshipNormalizer => ({
      type: relationship.type,
      from: relationship.from,
      to: relationship.to,
      ...(relationship.stableId === undefined ? {} : { stableId: relationship.stableId }),
      ...(relationship.observedAt === undefined ? {} : { observedAt: relationship.observedAt }),
      evidence: relationship.evidence,
      projection: relationshipProjection(relationship),
    }),
  );
  const derived = source.derived.map((rule): DerivedNormalizer => ({ id: rule.id, from: rule.from, to: rule.to, via: rule.via, version: rule.ruleVersion }));
  return { entitiesByLabel, entitiesByType, relationships, derived };
}
