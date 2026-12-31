import type { AdminLimitKey, LinkSettings } from '@neburyx/contracts';
import type { AiSettings, IdentityMode, SsoSettings, FilterKind, IconKey, PatternDefinition, PiiClass, PresetTemplate, ScreeningRoles, StyleOperator, StyleTone, StyleValue } from '@neburyx/contracts';
import { buildLinkAddress } from './link-address.js';

/** The most properties a source may list under `search` in all its entity types: each is a branch of the one search read. */
export const MAX_SEARCH_PROPERTIES = 100;

/** The most properties a source may list under `reference` in all its entity types: each is a branch of the one related-records read. */
export const MAX_REFERENCE_PROPERTIES = 100;
export const MAX_EVIDENCE_PROPERTIES = 100;
/** The most probes one facet read holds: one for each entity type that has a target, one for each match mode and one for the total. */
export const MAX_FACET_PROBES = 50;

export type LinkKind = 'entity' | 'evidence';

export interface LinkTemplate {
  readonly kind: LinkKind;
  readonly template: string;
  readonly placeholder: string;
  /** Set when the link of a keyed entity type holds the value itself: the mapping says so, and the link is built only for an unmasked request. */
  readonly carriesValue?: true;
}

/** A node property the customer maintains with the degree of one (relationship type, direction) pair of the entity type; only a count above the cap of the live read may take it, as `estimated`. */
export interface DegreeDeclaration {
  readonly type: string;
  readonly direction: 'out' | 'in';
  readonly property: string;
  /** A second node property that holds when the customer computed the number; without it the estimate carries no date. */
  readonly observedAt?: string;
}

export type StyleEffectModel =
  | { readonly kind: 'badge' | 'color'; readonly tone: StyleTone }
  | { readonly kind: 'icon'; readonly icon: IconKey }
  | { readonly kind: 'size'; readonly size: 'larger' };

/** One style rule: for an entity type, a look when one carried property matches. `values` hold one value for `eq` and the ordering operators, one to twenty for `in` and the two ends (low, high) for `between`. */
export interface StyleRuleModel {
  readonly id: string;
  readonly label: string;
  readonly appliesTo: string;
  readonly when: { readonly property: string; readonly op: StyleOperator; readonly values: readonly StyleValue[] };
  readonly effect: StyleEffectModel;
}

export interface PropertyDisplayModel {
  readonly label?: string;
  readonly unit?: string;
}

/** An entity type that stands for a link: its two leg relationship types, in order, and the properties of its own that hold the value, the time and the unit. */
export interface IntermediaryModel {
  readonly firstLeg: string;
  readonly secondLeg: string;
  readonly valueProperty?: string;
  readonly timeProperty?: string;
  readonly unit?: AnalysisUnit;
}

export interface EntityModel {
  readonly type: string;
  readonly label: string;
  /** Present only when the mapping declares it, so a mapping without one keeps its configuration hash. */
  readonly description?: string;
  readonly stableId: string;
  readonly title: string;
  readonly titleProperties: readonly string[];
  readonly titleUsesPii: boolean;
  readonly search: readonly string[];
  readonly reference: readonly string[];
  readonly pii: readonly string[];
  /** The class the mapping gives a `pii` field, which picks the shape of its mask; a field without one is masked fully. */
  readonly piiClasses?: Readonly<Record<string, PiiClass>>;
  readonly filterable: readonly string[];
  /** The kind the mapping declares for a filterable property; present only when it declares some, so a mapping without them keeps its configuration hash. */
  readonly kinds?: Readonly<Record<string, FilterKind>>;
  /** The label and the unit the mapping gives a property, for screens; present only when it gives some, so a mapping without them keeps its configuration hash. */
  readonly propertyDisplay?: Readonly<Record<string, PropertyDisplayModel>>;
  /** The properties an expansion may rank its pages by; present only when the mapping declares some, so a mapping without them keeps its configuration hash. */
  readonly sortable?: readonly string[];
  /** Present only when the mapping declares degree properties, so a mapping without them keeps its configuration hash. */
  readonly degree?: readonly DegreeDeclaration[];
  /** Present only when the mapping declares it: `identifier` for a type whose values are compared across records, `actor` for a party. */
  readonly analysisRole?: 'identifier' | 'actor';
  /** Present only on an identifier type whose mapping names the property that holds the identifier's value. */
  readonly identifierValueProperty?: string;
  /** Present only when the mapping declares this type as a link between two others. */
  readonly intermediary?: IntermediaryModel;
  /** Present only when the mapping declares it: the properties that carry a name and those that carry an identifier, for screening. */
  readonly screening?: EntityScreening;
  readonly link?: LinkTemplate;
  readonly display: {
    readonly name?: string;
    readonly icon: IconKey;
    readonly keyProperties: readonly string[];
    readonly stateProperty?: string;
  };
}

/** The link of an entity for a request: none when the type has none, none when the address cannot be built, and none for a keyed type while masked, since its link holds the value. Built from the raw value, which the caller read from the reference on the server. */
export function entityLinkFor(entity: Pick<EntityModel, 'link' | 'pii' | 'stableId'>, value: string, mask: boolean): string | undefined {
  const { link } = entity;
  if (link === undefined) return undefined;
  if (isKeyed(entity) && (mask || link.carriesValue !== true)) return undefined;
  return buildLinkAddress(link, value);
}

/** True when the stable ID property is also a `pii` property: the reference of such a node is a keyed token, never the value. Derived, so it is not part of the model and the configuration hash. */
export const isKeyed = (entity: Pick<EntityModel, 'pii' | 'stableId'>): boolean => entity.pii.includes(entity.stableId);

export type EntityScreening = ScreeningRoles;

export type AnalysisUnit = { readonly kind: 'text'; readonly text: string } | { readonly kind: 'property'; readonly property: string };

/** The roles of a relationship type for analysis; present only when the mapping declares some. */
export interface RelationshipAnalysis {
  readonly valueProperty?: string;
  readonly timeProperty?: string;
  readonly unit?: AnalysisUnit;
}

export interface RelationshipModel {
  readonly type: string;
  readonly from: string;
  readonly to: string;
  /** As for an entity type: present only when declared. */
  readonly description?: string;
  readonly stableId?: string;
  readonly aggregate: boolean;
  readonly observedAt?: string;
  readonly evidence: readonly string[];
  readonly filterable: readonly string[];
  /** As for an entity type: present only when declared. */
  readonly kinds?: Readonly<Record<string, FilterKind>>;
  readonly propertyDisplay?: Readonly<Record<string, PropertyDisplayModel>>;
  /** As for an entity type: present only when declared. */
  readonly sortable?: readonly string[];
  readonly evidenceLink?: LinkTemplate;
  readonly analysis?: RelationshipAnalysis;
}

export interface DerivedRuleModel {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly via: readonly string[];
  readonly ruleVersion: number;
  readonly stopListProperty?: string;
}

export interface PresetModel {
  readonly id: string;
  readonly name: string;
  readonly template: PresetTemplate;
  readonly bind: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
}

/** A pattern of the pack by its form and id, in the pack's order. */
export interface PatternOrderEntry {
  readonly form: 'preset' | 'definition';
  readonly id: string;
}

/** A built-in pattern written as a definition (the definition of a pattern built in the app) in the mapping: it names this source's own types, so it is declared here. */
export interface BuiltInDefinitionModel {
  readonly id: string;
  readonly name: string;
  readonly definition: PatternDefinition;
  readonly description?: string;
  readonly group?: string;
  readonly tag?: string;
}

export interface BudgetsModel {
  readonly timeoutMs: number;
  readonly maxPage: number;
  readonly defaultPage: number;
  readonly maxHops: number;
  readonly pathResultsCap: number;
  readonly userConcurrency: number;
  readonly sourceConcurrency: number;
  readonly queueWaitMs: number;
  readonly breakerFailures: number;
  readonly breakerWindowMs: number;
  readonly breakerCooldownMs: number;
  readonly heavyOpThreshold: number;
  /** The most relationships a ranking may have to match before it is read; above it the ranking is refused. Only when the mapping sets it; `RANKED_READ_MAX_NEIGHBORS` otherwise. */
  readonly rankedReadMaxNeighbors?: number;
  readonly requestsPerMinute: number;
  /** The most UTF-8 bytes one source value may take in a response; absent when the mapping sets none, so the hash of a mapping without it is what it was, and the gate takes `VALUE_BYTES_DEFAULT`. */
  readonly maxValueBytes?: number;
}

interface DemoCaseModel {
  readonly entityType: string;
  readonly stableId: string;
  readonly caseRef: string;
}

export interface TypeRuleModel {
  readonly entities: readonly string[];
  readonly relationships: readonly string[];
}

/** The types hidden from each role, as the operator named them. A role that hides nothing is left out. */
export type TypeRulesModel = Readonly<Partial<Record<'administrator' | 'investigator' | 'viewer', TypeRuleModel>>>;

export interface SourceModel {
  readonly id: string;
  readonly uri: string;
  readonly database: string;
  readonly auth: { readonly usernameEnv: string; readonly passwordEnv: string };
  readonly synthetic: boolean;
  readonly demoCase?: DemoCaseModel;
  readonly budgets: BudgetsModel;
  readonly vocabulary: { readonly caseRef?: string };
  readonly entities: readonly EntityModel[];
  readonly relationships: readonly RelationshipModel[];
  readonly derived: readonly DerivedRuleModel[];
  readonly presets: readonly PresetModel[];
  /** Absent when the mapping declares none, so the hash of a mapping without any is what it was. */
  readonly builtInDefinitions?: readonly BuiltInDefinitionModel[];
  /** The order the pack lists its patterns in across presets and definitions. Present only when it has both, since one form alone keeps the pack's order in its own list; not part of the hash, so a mapping's hash is what it was. */
  readonly patternOrder?: readonly PatternOrderEntry[];
  /** The limits the file sets itself, outside `configHash`; absent when it sets none. */
  readonly declaredLimits?: readonly AdminLimitKey[];
  readonly styleRules: readonly StyleRuleModel[];
  readonly configHash: string;
}

/** How many days deleted investigations and exports are kept. */
export interface RetentionModel {
  readonly deletedInvestigationsDays: number;
  readonly exportsDays: number;
  /** The settings the file sets itself, which the console cannot change; absent when it sets neither. */
  readonly pinned?: readonly ('retention.exports_days' | 'retention.deleted_investigations_days')[];
  /** Absent when the operator did not set it: evidence packs are then kept for ever. */
  readonly evidencePacksDays?: number;
}

/** The `auth` block as written: how a person is identified, and the name a sign-in page shows. */
interface AuthSettings {
  readonly mode?: Exclude<IdentityMode, 'none'>;
  readonly organization?: string;
  /** The `auth.session` block as written; read by the sign-in code. */
  readonly session?: unknown;
  /** The environment variable that holds the key of the authenticator secrets. */
  readonly totp_key_env?: string;
  readonly break_glass?: { readonly allowed_cidrs?: readonly string[] };
  readonly lockout?: unknown;
  readonly sign_in_limits?: unknown;
  readonly sso?: SsoSettings;
}

export interface MappingModel {
  readonly sources: readonly SourceModel[];
  readonly ai?: AiSettings;
  readonly auth?: AuthSettings;
  /** The `server` block as written; read where a sign-in mode is set. */
  readonly server?: unknown;
  /** Signed deep links: allowed only with a sign-in mode. */
  readonly links?: LinkSettings;
  /**
   * The types hidden from a role, by source ID; absent when no rule hides anything. Kept beside the sources: a rule is no part of what a source is, so it stays out of the source's hash and out of every view of the source.
   */
  readonly typeRules?: Readonly<Record<string, TypeRulesModel>>;
  /** Absent only in a model that was not loaded from a file; read it with `retentionOf`. */
  readonly retention?: RetentionModel;
}
