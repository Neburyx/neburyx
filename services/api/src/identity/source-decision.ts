import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { allowanceOf, COMMUNITY_POLICY_VERSION, policyDecisionSchema, type PolicyDecision, type SourceAuthorizationRequest, type TypeRestriction } from '@neburyx/contracts';
import { z } from 'zod';
import { restrictionKeyOf, restrictionOf, type Restriction } from '../mapping/narrow.js';
import { AppError, UnrecordedRules, UnreadSourceRules } from '../errors.js';
import type { MappingModel } from '../mapping/model.js';
import { MARK_REVISION, markDigestOf, personalMarksOf } from '../mapping/sensitivity.js';
import { effectiveRuleOf, RULE_REVISION, ruleDigestOf } from '../mapping/type-rules.js';
import { personDecisionOf, type PolicyProvider } from '../seams/seams.js';
import { confirmRecorded, readTogether, type ReadRecordedRules } from '../type-rules/against-record.js';

/** What a decision on a source is held to from its mapping: the declared types, which it may restrict some of (without them a decision that restricts any type is refused), and the personal marks. */
interface DeclaredTypes {
  readonly entityTypes: ReadonlySet<string>;
  readonly relationshipTypes: ReadonlySet<string>;
  /** What names, in a version, the rule that hides these types; without it a signed-in person's decision that restricts any type is refused. */
  readonly ruleDigestOf?: (restriction: TypeRestriction) => string;
  /** Present where the mapping marks a property of the source `pii`. `digestOf` names the marks in a version; without it a signed-in person's decision on the source is refused. */
  readonly personalMarks?: { readonly digestOf?: () => string };
  /** Present for a source of the mapping where there is a sign-in: asks the record of the type rules, and throws where this process may not serve the source. */
  readonly confirmRules?: (() => Promise<void>) | undefined;
  /** In its place for a source the mapping does not hold: throws where rules are recorded for it, so that nothing of it is destroyed on the word of a file that lacks it. */
  readonly confirmAbsent?: (() => Promise<void>) | undefined;
}

export interface DeclaredTypesOf {
  (sourceId: string): DeclaredTypes;
  /** The same for one piece of work over several sources, which reads the record of all of them together. It is made anew for each piece of work, so that no answer is kept. */
  readonly forSources?: (sourceIds: readonly string[]) => DeclaredTypesOf;
}

export const readingTogether = (declaredTypesOf: DeclaredTypesOf | undefined, sourceIds: readonly string[]): DeclaredTypesOf | undefined => declaredTypesOf?.forSources?.(sourceIds) ?? declaredTypesOf;

/**
 * The declared types of the sources of a mapping, read at each call; a source the mapping does not hold declares none. `versionKey` keys the names a version gives a rule and the marks. `record` is given where there is a
 * sign-in, without which there is no rule: a decision on a source of the mapping then also asks the record whether this process holds its recorded rules, and `onUnrecorded` hears of a source it does not.
 */
export function declaredTypesIn(mapping: MappingModel, versionKey: Buffer, record?: ReadRecordedRules, onUnrecorded?: (sourceId: string) => void): DeclaredTypesOf {
  const declared = (sourceId: string): DeclaredTypes => {
    const source = mapping.sources.find((each) => each.id === sourceId);
    const marks = personalMarksOf(source?.entities ?? []);
    const confirm = async (read: ReadRecordedRules): Promise<void> => {
      try {
        await confirmRecorded(mapping, sourceId, read);
      } catch (error) {
        if (error instanceof UnrecordedRules) onUnrecorded?.(sourceId);
        throw error;
      }
    };
    return {
      entityTypes: new Set(source?.entities.map((entity) => entity.type)),
      relationshipTypes: new Set(source?.relationships.map((relationship) => relationship.type)),
      ruleDigestOf: ({ entityTypes, relationshipTypes }) => ruleDigestOf(versionKey, RULE_REVISION, effectiveRuleOf(source?.entities ?? [], { entities: entityTypes, relationships: [...new Set(relationshipTypes)] })),
      ...(marks.length === 0 ? {} : { personalMarks: { digestOf: () => markDigestOf(versionKey, MARK_REVISION, marks) } }),
      ...(record === undefined ? {} : source === undefined ? { confirmAbsent: () => confirm(record) } : { confirmRules: () => confirm(record) }),
    };
  };
  if (record === undefined) return declared;
  return Object.assign(declared, { forSources: (sourceIds: readonly string[]) => declaredTypesIn(mapping, versionKey, readTogether(sourceIds, record), onUnrecorded) });
}

/** Whether the policy decides on a source itself, beside the person: only such a decision can permit a reveal. */
export const decidesOnSources = (policy: PolicyProvider): boolean => policy.decideSource !== undefined;

const UNREADABLE: PolicyDecision = { allowed: false, reason: 'policy-unavailable' };
const REFUSED_SOURCE: PolicyDecision = { allowed: false, reason: 'no-grant' };
/** The answer of a policy that decides no source of its own. */
const sourceAnswerSchema = z.discriminatedUnion('allowed', [z.object({ allowed: z.literal(true) }), z.object({ allowed: z.literal(false), reason: z.string() })]);
const PERSON_VERSION = /^(administrator|investigator|viewer)\.g(0|[1-9][0-9]*)$/;
/** The version of a signed-in person's decision, written from what the request holds of them; a person with no role or no grants version has none. */
const versionOfPerson = ({ role, grantsVersion }: SourceAuthorizationRequest['principal']): string | undefined => (role === null || grantsVersion === undefined ? undefined : `${role}.g${grantsVersion}`);

/** The first decision of a request on a source, and whether a later one of the same request was another. */
interface Made {
  readonly first: PolicyDecision;
  other?: true;
}

const made = new AsyncLocalStorage<Map<string, Made>>();
const madeKey = (principalId: string, sourceId: string): string => JSON.stringify([principalId, sourceId]);
const allowedOf = (decision: PolicyDecision): string => (decision.allowed ? JSON.stringify([allowanceOf(decision.policyVersion), restrictionKeyOf(restrictionOf(decision))]) : decision.reason);

/** Runs `work` keeping what was decided in it for each person and source, so that what an answer says of its source comes from the decisions it was made under and not from one asked afterwards. */
export const keepingDecisions = <T>(work: () => T): T => made.run(new Map(), work);

/** The decision the request was answered under; none where the first refused the source, or where a later one refused it or allowed something else of it, as nothing says which of the two made the answer. */
export function decisionMadeFor(principalId: string, sourceId: string): PolicyDecision | undefined {
  const kept = made.getStore()?.get(madeKey(principalId, sourceId));
  return kept === undefined || kept.other === true || !kept.first.allowed ? undefined : kept.first;
}

function keep({ principal, sourceId }: SourceAuthorizationRequest, decision: PolicyDecision): PolicyDecision {
  const kept = made.getStore();
  if (kept === undefined) return decision;
  const key = madeKey(principal.id, sourceId);
  const held = kept.get(key);
  if (held === undefined) kept.set(key, { first: decision });
  else if (allowedOf(decision) !== allowedOf(held.first)) held.other = true;
  return decision;
}

function answerOf(decision: unknown): PolicyDecision {
  const parsed = policyDecisionSchema.safeParse(decision);
  return parsed.success ? parsed.data : UNREADABLE;
}

/** What the policy decides for a person with no source in question; an answer of the wrong shape is one the application cannot honor. */
export async function personAnswerOf(policy: PolicyProvider, principal: SourceAuthorizationRequest['principal']): Promise<PolicyDecision> {
  return answerOf(await personDecisionOf(policy, { principal }));
}

function restrictsOnly(decision: Extract<PolicyDecision, { allowed: true }>, declared: DeclaredTypes | undefined): boolean {
  return (
    decision.restrictedEntityTypes.every((type) => declared?.entityTypes.has(type) === true) &&
    decision.restrictedRelationshipTypes.every((type) => declared?.relationshipTypes.has(type) === true)
  );
}

/**
 * What a signed-in person's version of a source ends with, after what the policy wrote: `.r` where something is hidden from them, then `.p` where the source has personal marks. Undefined where a part is due and
 * cannot be named, so that no version leaves one out.
 */
function versionPartsOf({ restrictedEntityTypes: entityTypes, restrictedRelationshipTypes: relationshipTypes }: Extract<PolicyDecision, { allowed: true }>, declared: DeclaredTypes | undefined): string | undefined {
  let parts = '';
  if (entityTypes.length > 0 || relationshipTypes.length > 0) {
    const digest = declared?.ruleDigestOf?.({ entityTypes, relationshipTypes });
    if (digest === undefined) return undefined;
    parts += `.r${digest}`;
  }
  if (declared?.personalMarks !== undefined) {
    const digest = declared.personalMarks.digestOf?.();
    if (digest === undefined) return undefined;
    parts += `.p${digest}`;
  }
  return parts;
}

/**
 * What the policy decides for a person on one source, and the one place the application asks it. The read is masked when the decision of the person or of the source says so. A refusal of either is a
 * refusal, and so is an answer the application cannot honor: one of the wrong shape, one whose version does not name the person's role and grants, the sensitive-properties grant and the masking it answers with,
 * the version `none` for a person a sign-in resolved, or a restricted type the mapping does not declare. The version returned for a signed-in person ends with what the policy does not write: `.r` and the name of what
 * is restricted, then `.p` and the name of the source's personal marks. A changed rule or mark is so a changed version, whatever else is the same.
 *
 * Where the person may read the source and the record holds other rules for it than this process does, or cannot be read, it throws a `RulesRefusal`: whoever catches what this throws lets that one through.
 */
export async function sourceDecisionOf(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf: DeclaredTypesOf | undefined): Promise<PolicyDecision> {
  return keep(request, await decidedOn(policy, request, declaredTypesOf));
}

async function decidedOn(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf: DeclaredTypesOf | undefined): Promise<PolicyDecision> {
  const person = await personAnswerOf(policy, request.principal);
  if (!person.allowed) return person;
  const community = person.policyVersion === COMMUNITY_POLICY_VERSION;
  // `none` is only for a person no sign-in resolved, whose grants were therefore never read
  if (community ? request.principal.grantsVersion !== undefined : !PERSON_VERSION.test(person.policyVersion) || (request.principal.grantsVersion !== undefined && person.policyVersion !== versionOfPerson(request.principal)) || policy.decideSource === undefined) return UNREADABLE;
  let source: PolicyDecision;
  if (policy.decideSource === undefined) {
    const answered = sourceAnswerSchema.safeParse(await policy.authorizeSource(request));
    // a policy that could not answer has not refused the source, and a list must not read it as if it had
    if (!answered.success || (!answered.data.allowed && answered.data.reason === 'policy-unavailable')) source = UNREADABLE;
    else source = answered.data.allowed ? person : REFUSED_SOURCE;
  } else source = answerOf(await policy.decideSource(request));
  if (!source.allowed) return source;
  const masked = person.maskSensitive || source.maskSensitive;
  const expected = community ? COMMUNITY_POLICY_VERSION : `${person.policyVersion}.s${source.sensitiveGrant ? 1 : 0}.m${masked ? 1 : 0}`;
  const declared = declaredTypesOf?.(request.sourceId);
  // a reveal the grant does not carry is an answer the application cannot honor
  if (source.policyVersion !== expected || (source.mayReveal === true && !source.sensitiveGrant) || !restrictsOnly(person, declared) || !restrictsOnly(source, declared)) return UNREADABLE;
  // asked only for a person the policy allows, so that one without the grant learns nothing of the rules, and asked every time: no answer is kept
  await declared?.confirmRules?.();
  const decision = { ...source, maskSensitive: masked };
  if (community) return decision;
  const parts = versionPartsOf(source, declared);
  return parts === undefined ? UNREADABLE : { ...decision, policyVersion: `${source.policyVersion}${parts}` };
}

/** For what names the sources a person may reach and holds nothing of them: the record of the rules is not asked. */
export const withoutRulesRecord = (declaredTypesOf: DeclaredTypesOf | undefined): DeclaredTypesOf | undefined =>
  declaredTypesOf === undefined ? undefined : (sourceId) => ({ ...declaredTypesOf(sourceId), confirmRules: undefined });

/** The policy version of the decision for a person on a source. A person with no such decision has none, so what would bind to it is refused. */
export async function sourceVersionOf(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf: DeclaredTypesOf | undefined): Promise<string> {
  const decision = await sourceDecisionOf(policy, request, declaredTypesOf);
  if (!decision.allowed) throw new AppError('ACCESS_DENIED');
  return decision.policyVersion;
}

/**
 * One source of a list over several, or undefined where the person may not read it. A source this process may not serve by its rules keeps its rows, as one all of whose types are hidden from the person, so that a list
 * shows nothing the source gave them.
 */
async function listedSourceOf(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf: DeclaredTypesOf | undefined): Promise<{ readonly sourceId: string; readonly version: string; readonly restriction: Restriction | undefined } | undefined> {
  const { sourceId } = request;
  try {
    const decision = await sourceDecisionOf(policy, request, declaredTypesOf);
    return decision.allowed ? { sourceId, version: decision.policyVersion, restriction: restrictionOf(decision) } : undefined;
  } catch (error) {
    if (!(error instanceof UnrecordedRules || error instanceof UnreadSourceRules)) throw error;
    const declared = declaredTypesOf?.(sourceId);
    return { sourceId, version: 'unrecorded', restriction: { entityTypes: [...(declared?.entityTypes ?? [])], relationshipTypes: [...(declared?.relationshipTypes ?? [])] } };
  }
}

/**
 * The decisions a list over several sources is made under. `version` is what its pages are bound to: a digest of the person's version and of each configured source they may read with its version, so that a change of any
 * of those decisions, a source gained or lost among them, is a different version. It is `none` for the Community policy alone. `versions` holds the sources the person may read; under the Community policy, whose answers
 * cannot change, only the `listed` ones are asked about.
 */
export async function listDecisionOf(
  policy: PolicyProvider,
  { principal, configured, listed }: { readonly principal: SourceAuthorizationRequest['principal']; readonly configured: readonly string[]; readonly listed: readonly string[] },
  declaredTypesOf: DeclaredTypesOf | undefined,
): Promise<{ readonly version: string; readonly versions: ReadonlyMap<string, string>; readonly restrictions: ReadonlyMap<string, Restriction> }> {
  const person = await personAnswerOf(policy, principal);
  const community = person.allowed && person.policyVersion === COMMUNITY_POLICY_VERSION && principal.grantsVersion === undefined;
  const asked = configured.filter((sourceId) => !community || listed.includes(sourceId)).sort();
  const declared = readingTogether(declaredTypesOf, asked);
  const decided = (await Promise.all(asked.map((sourceId) => listedSourceOf(policy, { principal, sourceId }, declared)))).filter((entry) => entry !== undefined);
  const versions = new Map(decided.map(({ sourceId, version }) => [sourceId, version] as const));
  const version = community ? COMMUNITY_POLICY_VERSION : createHash('sha256').update(JSON.stringify([person.allowed ? person.policyVersion : null, [...versions]])).digest('hex');
  // what of each source is hidden from the person, for the sources something of which is
  const restrictions = new Map(decided.flatMap(({ sourceId, restriction }) => (restriction === undefined ? [] : [[sourceId, restriction] as const])));
  return { version, versions, restrictions };
}
