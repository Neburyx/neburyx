import { createHash } from 'node:crypto';
import { COMMUNITY_POLICY_VERSION, policyDecisionSchema, type PolicyDecision, type SourceAuthorizationRequest } from '@neburyx/contracts';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { personDecisionOf, type PolicyProvider } from '../seams/seams.js';

/** The types a source's mapping declares. Only a test gives them, which lets a decision restrict some of them; without them a decision that restricts any type is refused. */
interface DeclaredTypes {
  readonly entityTypes: ReadonlySet<string>;
  readonly relationshipTypes: ReadonlySet<string>;
}

export type DeclaredTypesOf = (sourceId: string) => DeclaredTypes;

/** Whether the policy decides on a source itself, beside the person: only such a decision can permit a reveal. */
export const decidesOnSources = (policy: PolicyProvider): boolean => policy.decideSource !== undefined;

const UNREADABLE: PolicyDecision = { allowed: false, reason: 'policy-unavailable' };
const REFUSED_SOURCE: PolicyDecision = { allowed: false, reason: 'no-grant' };
/** The answer of a policy that decides no source of its own. */
const sourceAnswerSchema = z.discriminatedUnion('allowed', [z.object({ allowed: z.literal(true) }), z.object({ allowed: z.literal(false), reason: z.string() })]);
const PERSON_VERSION = /^(administrator|investigator|viewer)\.g(0|[1-9][0-9]*)$/;
/** The version of a signed-in person's decision, written from what the request holds of them; a person with no role or no grants version has none. */
const versionOfPerson = ({ role, grantsVersion }: SourceAuthorizationRequest['principal']): string | undefined => (role === null || grantsVersion === undefined ? undefined : `${role}.g${grantsVersion}`);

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
 * What the policy decides for a person on one source, and the one place the application asks it. The read is masked when the decision of the person or of the source says so. A refusal of either is a
 * refusal, and so is an answer the application cannot honor: one of the wrong shape, one whose version does not name the person's role and grants, the sensitive-properties grant and the masking it answers with,
 * the version `none` for a person a sign-in resolved, or a restricted type.
 */
export async function sourceDecisionOf(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf?: DeclaredTypesOf): Promise<PolicyDecision> {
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
  return { ...source, maskSensitive: masked };
}

/** The policy version of the decision for a person on a source. A person with no such decision has none, so what would bind to it is refused. */
export async function sourceVersionOf(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf?: DeclaredTypesOf): Promise<string> {
  const decision = await sourceDecisionOf(policy, request, declaredTypesOf);
  if (!decision.allowed) throw new AppError('ACCESS_DENIED');
  return decision.policyVersion;
}

/** The version a result read for a person on a source may be kept and served under: none without a decision, nor under one that restricts a type, whose reads a later decision could not be told apart from. */
export async function cacheableVersionOf(policy: PolicyProvider, request: SourceAuthorizationRequest, declaredTypesOf?: DeclaredTypesOf): Promise<string | undefined> {
  const decision = await sourceDecisionOf(policy, request, declaredTypesOf);
  return decision.allowed && decision.restrictedEntityTypes.length === 0 && decision.restrictedRelationshipTypes.length === 0 ? decision.policyVersion : undefined;
}

/**
 * The decisions a list over several sources is made under. `version` is what its pages are bound to: a digest of the person's version and of each configured source they may read with its version, so that a change of any
 * of those decisions, a source gained or lost among them, is a different version. It is `none` for the Community policy alone. `versions` holds the sources the person may read; under the Community policy, whose answers
 * cannot change, only the `listed` ones are asked about.
 */
export async function listDecisionOf(
  policy: PolicyProvider,
  { principal, configured, listed }: { readonly principal: SourceAuthorizationRequest['principal']; readonly configured: readonly string[]; readonly listed: readonly string[] },
  declaredTypesOf?: DeclaredTypesOf,
): Promise<{ readonly version: string; readonly versions: ReadonlyMap<string, string> }> {
  const person = await personAnswerOf(policy, principal);
  const community = person.allowed && person.policyVersion === COMMUNITY_POLICY_VERSION && principal.grantsVersion === undefined;
  const asked = configured.filter((sourceId) => !community || listed.includes(sourceId)).sort();
  const decided = await Promise.all(asked.map(async (sourceId) => ({ sourceId, decision: await sourceDecisionOf(policy, { principal, sourceId }, declaredTypesOf) })));
  const versions = new Map(decided.flatMap(({ sourceId, decision }) => (decision.allowed ? [[sourceId, decision.policyVersion] as const] : [])));
  const version = community ? COMMUNITY_POLICY_VERSION : createHash('sha256').update(JSON.stringify([person.allowed ? person.policyVersion : null, [...versions]])).digest('hex');
  return { version, versions };
}
