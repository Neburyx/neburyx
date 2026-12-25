import { RESERVED_SOURCE_IDS } from './reserved-source-ids.js';
import { addressableTextOfAtMost, aiSettingsSchema, BUILT_IN_DEFINITION_LIMITS, FILTER_KINDS, iconKeySchema, MAX_CASE_REF_LENGTH, MAX_PROPERTY_LABEL, MAX_PROPERTY_UNIT, MAX_STABLE_ID_LENGTH, MAX_STYLE_LABEL, PII_CLASSES, presetTemplateSchema, STYLE_OPERATORS, type PiiClass, SIGN_IN_MODES, isProviderAddress } from '@neburyx/contracts';
import { z } from 'zod';
import { isAddressRange } from '../identity/server-settings.js';
import { isWellFormed } from '../reference/well-formed.js';
import { budgetsSchema } from './budgets.js';
import { retentionSchema } from './retention.js';
import { typeRulesSchema } from './type-rules.js';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const URI_SCHEMES = ['neo4j:', 'neo4j+s:', 'neo4j+ssc:', 'bolt:', 'bolt+s:', 'bolt+ssc:'];

/** A name is well-formed Unicode: a lone surrogate would be replaced when the name is encoded as UTF-8, so two different names could share one encoding. */
const name = z.string().min(1).refine((text) => isWellFormed(text) && !text.includes('\u0000'), { message: 'must be well-formed Unicode (no unpaired surrogate, no NUL)' });
const property = z.string().min(1).regex(/^[^{}]*$/);
const propertyList = z.array(property);
/** A plain-text meaning of a type: one to 300 characters, well-formed, no control characters. */
const description = z.string().min(1).max(300).refine((text) => isWellFormed(text) && !/[\u0000-\u001f\u007f-\u009f]/.test(text), { message: 'must be plain text of 1 to 300 characters with no control characters' });

const isPlainText = (text: string): boolean => isWellFormed(text) && !/[\u0000-\u001f\u007f-\u009f]/.test(text);

/** The longest `kind` of a screening identifier: the screening library's own limit for a list's identifier kind. */
const MAX_SCREENING_KIND = 128;

/** How a screen names a property and the unit it is measured in: both are optional, at least one is given (checked when the source is built). */
const propertyDisplaySchema = z.record(property, z.strictObject({ label: z.string().trim().min(1).max(MAX_PROPERTY_LABEL).refine(isPlainText, { message: 'must be plain text' }).optional(), unit: z.string().trim().min(1).max(MAX_PROPERTY_UNIT).refine(isPlainText, { message: 'must be plain text' }).optional() }));

/** The kind a mapping declares for filterable properties, by property name; a hint for screens, never read by a statement. */
const kindsSchema = z.record(property, z.enum(FILTER_KINDS));

/**
 * A style rule: for one entity type, one condition on one property and one effect. The value and the effect are checked against the type's mapping when the source is built (their reasons need it), so here only their shape is: a value of any plain kind, an effect of any plain kind.
 */
const styleRuleSchema = z.strictObject({
  id: name,
  label: z
    .string()
    .min(1)
    .max(MAX_STYLE_LABEL)
    .refine((text) => isWellFormed(text) && !/[\u0000-\u001f\u007f-\u009f]/.test(text), { message: 'must be plain text with no control characters' }),
  applies_to: name,
  when: z.strictObject({ property, op: z.enum(STYLE_OPERATORS), value: z.unknown() }),
  effect: z.unknown(),
});

const envName = z.string().regex(ENV_NAME);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A `pii` entry: a property name, or `{ property, class }` where the class (`name`, `email`, `phone`, `date` or `text`) picks the shape of its mask. */
const piiEntry = z.unknown().transform((value, context): { readonly property: string; readonly class?: PiiClass } => {
  const problem = (message: string) => {
    context.addIssue({ code: 'custom', message });
    return z.NEVER;
  };
  if (typeof value === 'string') return property.safeParse(value).success ? { property: value } : problem('has an invalid format');
  if (!isRecord(value)) return problem('must be a property name or { property, class }');
  const unknownKey = Object.keys(value).find((key) => key !== 'property' && key !== 'class');
  if (unknownKey !== undefined) return problem(`has the key ${unknownKey}, which is not property or class`);
  const named = value['property'];
  const given = value['class'];
  if (typeof named !== 'string' || !property.safeParse(named).success) return problem('has no property name');
  if (given === undefined) return { property: named };
  const piiClass = PII_CLASSES.find((candidate) => candidate === given);
  return piiClass === undefined ? problem(`has a class that is not ${PII_CLASSES.join(', ')}`) : { property: named, class: piiClass };
});

function isPlainData(root: unknown): boolean {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value === 'string' || typeof value === 'boolean') continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return false;
      continue;
    }
    if (Array.isArray(value)) {
      pending.push(...value);
      continue;
    }
    if (typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      pending.push(...Object.values(value));
      continue;
    }
    return false;
  }
  return true;
}

const uriSchema = z.string().superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({ code: 'custom', message: 'is not a valid connection address' });
    return;
  }
  if (!URI_SCHEMES.includes(url.protocol)) {
    context.addIssue({ code: 'custom', message: 'has a scheme that is not neo4j, neo4j+s, neo4j+ssc, bolt, bolt+s or bolt+ssc' });
  } else if (url.hostname === '') {
    context.addIssue({ code: 'custom', message: 'has no host' });
  } else if (url.username !== '' || url.password !== '') {
    context.addIssue({ code: 'custom', message: 'carries credentials; use auth' });
  }
});

const authSchema = z.strictObject({
  kind: z.literal('basic'),
  username_env: envName,
  password_env: envName,
});

const displaySchema = z.strictObject({
  name: name.optional(),
  icon: iconKeySchema.optional(),
  key_properties: propertyList.optional(),
  state_property: property.optional(),
});

/** A property read by name in a statement, so one the gate could not quote (a backtick, a backslash, a control character, or only whitespace) is refused here. */
const quotableProperty = property.refine((text) => text.trim() !== '' && !/[`\\\u0000-\u001f\u007f]/.test(text), { message: 'must not be only whitespace or hold a backtick, a backslash or a control character' });

const degreeEntrySchema = z.strictObject({
  type: name,
  direction: z.enum(['out', 'in']),
  property: quotableProperty,
  observed_at: quotableProperty.optional(),
});

/** An entity type that stands for a link between two others: the relationship types that are its two legs and the properties of its own that hold the value, the time and the unit. Which combinations are consistent is checked when the source is built. */
const intermediarySchema = z.strictObject({
  first_leg: name,
  second_leg: name,
  value_property: property.optional(),
  time_property: property.optional(),
  unit: z.string().trim().min(1).max(MAX_PROPERTY_UNIT).refine(isPlainText, { message: 'must be plain text' }).optional(),
  unit_property: property.optional(),
});

/** Which properties of an entity type carry a name and which carry an identifier (with the kind the operator's lists use for it), for screening. Checked against the type's projection when the source is built. */
const screeningSchema = z.strictObject({
  names: propertyList.optional(),
  identifiers: z.array(z.strictObject({ property, kind: z.string().trim().min(1).max(MAX_SCREENING_KIND).refine(isPlainText, { message: 'must be plain text' }) })).optional(),
});

const entitySchema = z.strictObject({
  type: name,
  label: name,
  description: description.optional(),
  stable_id: property,
  title: name.optional(),
  search: propertyList.optional(),
  reference: propertyList.optional(),
  pii: z.array(piiEntry).optional(),
  filterable: propertyList.optional(),
  kinds: kindsSchema.optional(),
  property_display: propertyDisplaySchema.optional(),
  sortable: propertyList.optional(),
  link: z.string().optional(),
  link_carries_value: z.boolean().optional(),
  display: displaySchema.optional(),
  degree: z.array(degreeEntrySchema).optional(),
  analysis_role: z.enum(['identifier', 'actor']).optional(),
  identifier_value_property: property.optional(),
  intermediary: intermediarySchema.optional(),
  screening: screeningSchema.optional(),
});

/** The roles a relationship type plays in analysis: which property carries the amount, which carries when, and the unit as fixed text or as a property. Which combinations are consistent is checked when the source is built. */
const analysisSchema = z.strictObject({
  value_property: property.optional(),
  time_property: property.optional(),
  unit: z.string().trim().min(1).max(MAX_PROPERTY_UNIT).refine(isPlainText, { message: 'must be plain text' }).optional(),
  unit_property: property.optional(),
});

const relationshipSchema = z.strictObject({
  type: name,
  from: name,
  to: name,
  description: description.optional(),
  stable_id: property.optional(),
  observed_at: property.optional(),
  evidence: propertyList.optional(),
  filterable: propertyList.optional(),
  kinds: kindsSchema.optional(),
  property_display: propertyDisplaySchema.optional(),
  sortable: propertyList.optional(),
  evidence_link: z.string().optional(),
  analysis: analysisSchema.optional(),
});

const derivedSchema = z.strictObject({
  id: name,
  from: name,
  to: name,
  via: z.array(name),
  rule_version: z.number().int().min(1),
  stop_list_property: property.optional(),
});

function isStringMap(value: unknown): value is Readonly<Record<string, string>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  return Object.getOwnPropertyNames(value).every((key) => {
    const member: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
    return key.length > 0 && typeof member === 'string' && member.length > 0;
  });
}

const stringMap = z.custom<Readonly<Record<string, string>>>(isStringMap, { message: 'must be a map of non-empty text keys and values' });

/** The longest sentence, section name and tag of a built-in definition. */
export const MAX_PATTERN_DESCRIPTION = BUILT_IN_DEFINITION_LIMITS.description;
export const MAX_PATTERN_GROUP = BUILT_IN_DEFINITION_LIMITS.group;
export const MAX_PATTERN_TAG = BUILT_IN_DEFINITION_LIMITS.tag;

const presetSchema = z.strictObject({
  id: name,
  name,
  template: presetTemplateSchema,
  bind: stringMap,
  labels: stringMap.optional(),
});

/** One entry of `patterns:`: a built-in run of a template (`template` and `bind`) or a built-in definition (`definition`, with an optional sentence, section and tag). Which one it is, and what each needs, is checked when the model is built, with a reason for each refusal. */
const patternEntrySchema = z.strictObject({
  id: name,
  name,
  template: presetTemplateSchema.optional(),
  bind: stringMap.optional(),
  labels: stringMap.optional(),
  definition: z.unknown().refine(isPlainData, { message: 'is not plain data (text, numbers, true or false, lists and maps)' }).optional(),
  description: z.string().min(1).max(MAX_PATTERN_DESCRIPTION).optional(),
  group: z.string().min(1).max(MAX_PATTERN_GROUP).optional(),
  tag: z.string().min(1).max(MAX_PATTERN_TAG).optional(),
});

const vocabularySchema = z.strictObject({ case_ref: name.optional() });

const demoCaseSchema = z.strictObject({
  entity: z.strictObject({ type: addressableTextOfAtMost(MAX_STABLE_ID_LENGTH), id: addressableTextOfAtMost(MAX_STABLE_ID_LENGTH) }),
  case_ref: addressableTextOfAtMost(MAX_CASE_REF_LENGTH),
});

const sourceSchema = z.strictObject({
  id: z.string().regex(SOURCE_ID).refine((id) => !RESERVED_SOURCE_IDS.includes(id), { message: 'is the first segment of the paths the API answers, so a deep link to this source could not reach the app: use another ID' }),
  uri: uriSchema,
  database: name,
  auth: authSchema,
  synthetic: z.boolean().optional(),
  demo_case: demoCaseSchema.optional(),
  budgets: budgetsSchema.optional(),
  hidden_types: typeRulesSchema.optional(),
  vocabulary: vocabularySchema.optional(),
  entities: z.array(entitySchema).min(1),
  relationships: z.array(relationshipSchema).optional(),
  derived: z.array(derivedSchema).optional(),
  patterns: z.array(patternEntrySchema).optional(),
  style_rules: z.array(z.unknown().refine(isPlainData, { message: 'is not plain data (text, numbers, true or false, lists and maps)' }).pipe(styleRuleSchema)).optional(),
});

/** The connection part of a source entry: the one check of an id, an address, a database name and the two environment variable names that a mapping file and `neburyx init` share. */
export const sourceConnectionSchema = sourceSchema.pick({ id: true, uri: true, database: true, auth: true });

/** How a person is identified. With no `mode` there is no sign-in, and `organization` alone changes nothing. */
// `server`, `auth.session`, `auth.lockout` and `auth.sign_in_limits` are read only where a mode is set, by the code that uses them, which names a bad key and never its value
const MAX_SCOPES = 20;
const MAX_SCOPE_LENGTH = 256;

const MAX_GROUPS_OF_A_ROLE = 100;
const MAX_GROUP_NAME = 255;
const MAX_CLAIM_NAME = 256;
/** The claims OpenID Connect gives about the person or the token: none of them lists a person's groups. One line of text, as the protocol writes such lists: some of these names are also words of domain packs, which code must not hold by themselves. */
const STANDARD_CLAIMS = new Set('sub name given_name family_name middle_name nickname preferred_username profile picture website email email_verified gender birthdate zoneinfo locale phone_number phone_number_verified address updated_at iss aud exp iat nbf jti nonce auth_time acr amr azp at_hash c_hash sid'.split(' '));

const groupNames = z.array(z.string().refine((text) => text !== '' && [...text].length <= MAX_GROUP_NAME, { message: 'must be a group name of 1 to 255 characters' })).max(MAX_GROUPS_OF_A_ROLE).optional();
const ROLE_KEYS = new Set(['administrator', 'investigator', 'viewer']);
// a loose object with its own refusal, so that an unknown key, which may be a group name written in the wrong place, is not quoted
const groupRoles = z.looseObject({ administrator: groupNames, investigator: groupNames, viewer: groupNames }).superRefine((roles, context) => {
  if (Object.keys(roles).some((key) => !ROLE_KEYS.has(key))) context.addIssue({ code: 'custom', message: 'has a key other than administrator, investigator and viewer' });
});

const ssoSettingsSchema = z.strictObject({
  issuer: z.string().max(2048).refine((address) => isProviderAddress(address) && !address.includes('?'), { message: 'must be an https address, or http on this machine, with no user name, password, query or fragment' }),
  client_id: name.refine((text) => !/[\u0000-\u001f\u007f-\u009f]/.test(text), { message: 'must hold no control character' }),
  client_secret_env: envName,
  groups_claim: z.string().min(1).max(MAX_CLAIM_NAME).refine((claim) => !STANDARD_CLAIMS.has(claim), { message: 'is a standard claim about the person or the token, which names no groups' }).optional(),
  roles: groupRoles.optional(),
  // a scope token of RFC 6749 §3.3
  scopes: z.array(z.string().max(MAX_SCOPE_LENGTH).regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/, { message: 'must be a scope name, with no space, quote or backslash' })).max(MAX_SCOPES).optional(),
});

// an empty list is refused, so that a mistake never opens the sign-in to every address
const breakGlassSchema = z.strictObject({ allowed_cidrs: z.array(z.string().refine(isAddressRange, { message: 'must be an address or a CIDR range' })).min(1, { message: 'must name an address or a range, or be left out' }).optional() });

const authSettingsSchema = z.strictObject({ break_glass: breakGlassSchema.optional(), mode: z.enum(SIGN_IN_MODES).optional(), organization: description.optional(), session: z.unknown().optional(), lockout: z.unknown().optional(), sign_in_limits: z.unknown().optional(), totp_key_env: envName.optional(), sso: ssoSettingsSchema.optional() }).superRefine((auth, context) => {
  if (auth.mode === 'sso' && auth.sso === undefined) context.addIssue({ code: 'custom', path: ['sso'], message: 'is required when mode is sso' });
  if (auth.mode !== 'sso' && auth.sso !== undefined) context.addIssue({ code: 'custom', path: ['sso'], message: 'is allowed only when mode is sso' });
  if (auth.mode !== 'sso' && auth.break_glass !== undefined) context.addIssue({ code: 'custom', path: ['break_glass'], message: 'is allowed only when mode is sso' });
});

const linksSettingsSchema = z.strictObject({ secret_env: envName, require_signature: z.boolean().optional() });

export const mappingFileSchema = z.strictObject({ sources: z.array(sourceSchema), retention: retentionSchema.optional(), ai: aiSettingsSchema.optional(), auth: authSettingsSchema.optional(), server: z.unknown().optional(), links: linksSettingsSchema.optional() });

export type RawMappingFile = z.infer<typeof mappingFileSchema>;
export type RawSource = z.infer<typeof sourceSchema>;
export type RawEntity = z.infer<typeof entitySchema>;
export type RawRelationship = z.infer<typeof relationshipSchema>;
export type RawStyleRule = z.infer<typeof styleRuleSchema>;
export type RawDerivedRule = z.infer<typeof derivedSchema>;
export type RawPreset = z.infer<typeof presetSchema>;
export type RawPatternEntry = z.infer<typeof patternEntrySchema>;
