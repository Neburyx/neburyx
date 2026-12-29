import { z } from 'zod';
import type { MeResponse } from './me.js';

export const CAPABILITIES = ['explore', 'save', 'export', 'ai', 'viewSensitive', 'manageUsers'] as const;
export const capabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof capabilitySchema>;

export const COMMUNITY_POLICY_VERSION = 'none';

/**
 * `none` is the version of the policy that decides nothing. The version of a role policy is the inputs of its decision, written out: the person's role, then the version of their grants
 * (`viewer.g0`), which counts up from `g0` and never repeats. That is the version of a person; the version of a person on one source adds whether they hold the sensitive-properties grant there
 * and whether what they read is masked (`viewer.g0.s0.m1`). The version is one person's: two decisions for one person with the same version were made from the same role and the same grants, so a role that changes and changes back
 * reads as the version it had and allows exactly what it allowed then. Where the source's mapping hides something from the role, the application ends the version with `.r` and 16 hex digits
 * (`viewer.g0.s0.m1.r0123456789abcdef`), a keyed hash of what is hidden, so a changed rule is a changed version too. Stored files rest on this: the version changes whenever what is hidden on the source changes, since the application names in it the restricted types the decision answers, and a policy hides nothing from a person whose version is `none`, which never changes. Where the source's mapping marks any property `pii`, it then ends with `.p` and 16 hex digits, a
 * keyed hash of the marks, so a changed mark is one as well. Two rules keep that true: every input of a decision is the role, the grants, that rule or those marks, and a
 * change to what a role may do (the table of capabilities of a role) is a change of the form of this text (a new prefix or a new pattern), because exports, evidence packs, checked lists and agent runs store the text
 * and compare it later.
 */
export const policyVersionSchema = z.string().regex(/^(none|(administrator|investigator|viewer)\.g(0|[1-9][0-9]*)(\.s[01]\.m[01](\.r[0-9a-f]{16})?(\.p[0-9a-f]{16})?)?)$/);
/** The version of a signed-in person's decision on one source: the form a stored record of that decision states. */
export const sourcePolicyVersionSchema = z.string().regex(/^(administrator|investigator|viewer)\.g(0|[1-9][0-9]*)\.s[01]\.m[01](\.r[0-9a-f]{16})?(\.p[0-9a-f]{16})?$/);

/** What a version says a person may do on its source: every part of it but the count of their grants, which is one for the person and moves with a grant on any source. */
export const allowanceOf = (version: string): string => version.replace(/\.g(0|[1-9][0-9]*)(?=\.|$)/, '');

/**
 * Whether something made for a person under `recorded` was made under what its source allows them `now`. With no sign-in (`none`) there is nothing to differ. A version that was not recorded, or cannot be told now,
 * is not the same.
 */
export const sameAllowance = (recorded: string | undefined, now: string | undefined): boolean =>
  now === COMMUNITY_POLICY_VERSION || (recorded !== undefined && now !== undefined && allowanceOf(recorded) === allowanceOf(now));

/** The header that says the answer's request was read under the policy's masking floor, with the value `policy`. */
export const MASK_FLOOR_HEADER = 'x-neburyx-mask-floor';

/** The header beside `MASK_FLOOR_HEADER` that names the source the request read, where the person may not turn masking off on it. */
export const MASK_SOURCE_HEADER = 'x-neburyx-mask-source';

/** The header a request carries to say which turn of the reveal switch it belongs to: a UUID, the same for every request of that turn. */
export const REVEAL_MARKER_HEADER = 'x-neburyx-reveal';

export const DENIAL_REASONS = ['no-role', 'no-grant', 'policy-unavailable'] as const;
export const denialReasonSchema = z.enum(DENIAL_REASONS);
export type DenialReason = z.infer<typeof denialReasonSchema>;

const typeNames = z.array(z.string().min(1));

const allowedDecisionSchema = z.strictObject({
  allowed: z.literal(true),
  capabilities: z.array(capabilitySchema),
  sensitiveGrant: z.boolean(),
  /** Whether the policy masks the `pii` properties of everything this person reads, whatever a request asks. */
  maskSensitive: z.boolean(),
  /** Whether this person may read without the mask where they ask to in so many words: on a source, or, for a decision about a person, on any. Absent where the policy offers that to no one; `false` where it does and they may not. */
  mayReveal: z.boolean().optional(),
  restrictedEntityTypes: typeNames,
  restrictedRelationshipTypes: typeNames,
  policyVersion: policyVersionSchema,
});

const refusedDecisionSchema = z.strictObject({
  allowed: z.literal(false),
  reason: denialReasonSchema,
});

export const policyDecisionSchema = z.discriminatedUnion('allowed', [allowedDecisionSchema, refusedDecisionSchema]);
export type PolicyDecision = z.infer<typeof policyDecisionSchema>;

/** The decision of a role policy: it never carries the Community version. */
export const rolePolicyDecisionSchema = policyDecisionSchema.refine((decision) => !decision.allowed || decision.policyVersion !== COMMUNITY_POLICY_VERSION, {
  message: 'a role policy never answers with the Community policy version',
});

export function communityDecision(): Extract<PolicyDecision, { allowed: true }> {
  return {
    allowed: true,
    capabilities: [...CAPABILITIES],
    sensitiveGrant: true,
    maskSensitive: false,
    restrictedEntityTypes: [],
    restrictedRelationshipTypes: [],
    policyVersion: COMMUNITY_POLICY_VERSION,
  };
}

/** A source a person may read, and whether they hold the sensitive-properties grant on it. */
interface SourceGrant {
  readonly sourceId: string;
  readonly viewSensitive: boolean;
}

/** The person of a request. Their source grants and the version of those grants are read with their role, in one read, and travel with the request; neither is a field of `GET /v1/me`. */
export type ResolvedPrincipal = MeResponse['principal'] & {
  readonly grants?: readonly SourceGrant[];
  readonly grantsVersion?: number;
};

export interface SourceAuthorizationRequest {
  readonly principal: ResolvedPrincipal;
  readonly sourceId: string;
}

export interface PersonAuthorizationRequest {
  readonly principal: ResolvedPrincipal;
}

export type SourceDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

/** What a source's mapping hides from one role: the entity types it names with every type that shares a label with one of them, and the relationship types it names. */
export interface TypeRestriction {
  readonly entityTypes: readonly string[];
  readonly relationshipTypes: readonly string[];
}

/** The restriction of a role on a source, from the mapping the process holds at the time of the call; undefined where it hides nothing from that role there. */
export type TypeRestrictionsOf = (sourceId: string, role: NonNullable<ResolvedPrincipal['role']>) => TypeRestriction | undefined;

/** What the application tells the sign-in code's policy when it asks for it. */
export interface PolicyContext {
  readonly typeRestrictionsOf: TypeRestrictionsOf;
}

export interface PolicyProvider {
  /** Set by a provider that restricts, in every decision on a source, what `PolicyContext` gave it for the person's role there. Without it, a process whose mapping holds such a rule does not start. */
  readonly enforcesTypeRules?: true;
  authorizeSource(request: SourceAuthorizationRequest): Promise<SourceDecision>;
  /** What the person may do, with no source in question: their capabilities, the sensitive-properties grant, the restricted types and the policy version. A provider without it is read as the Community policy, except that the person's `pii` values are masked. */
  decidePerson?(request: PersonAuthorizationRequest): Promise<PolicyDecision>;
  /** What the person may do on one source: the decision of `decidePerson` with that source's grant, the sensitive-properties grant of the grant and the version of the person on the source. It is also asked about IDs no configured source has, the empty one among them, and does not throw for them. */
  decideSource?(request: SourceAuthorizationRequest): Promise<PolicyDecision>;
}
