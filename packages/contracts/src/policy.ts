import { z } from 'zod';
import type { MeResponse } from './me.js';

export const CAPABILITIES = ['explore', 'save', 'export', 'ai', 'viewSensitive', 'manageUsers'] as const;
export const capabilitySchema = z.enum(CAPABILITIES);
export type Capability = z.infer<typeof capabilitySchema>;

export const COMMUNITY_POLICY_VERSION = 'none';

/** `none` is the version of the policy that decides nothing; a role policy's version counts up from `r1`. */
export const policyVersionSchema = z.string().regex(/^(none|r[1-9][0-9]*(\.g[1-9][0-9]*)?)$/);

export const DENIAL_REASONS = ['no-role', 'no-grant', 'unknown-source', 'policy-unavailable'] as const;
export const denialReasonSchema = z.enum(DENIAL_REASONS);
export type DenialReason = z.infer<typeof denialReasonSchema>;

const typeNames = z.array(z.string().min(1));

const allowedDecisionSchema = z.strictObject({
  allowed: z.literal(true),
  capabilities: z.array(capabilitySchema),
  sensitiveGrant: z.boolean(),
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
    restrictedEntityTypes: [],
    restrictedRelationshipTypes: [],
    policyVersion: COMMUNITY_POLICY_VERSION,
  };
}

/** The person of a request. The policy version of the person is read with their role, in one read, and travels with the request; it is never a field of `GET /v1/me`. */
export type ResolvedPrincipal = MeResponse['principal'] & { readonly policyVersion?: number };

export interface SourceAuthorizationRequest {
  readonly principal: ResolvedPrincipal;
  readonly sourceId: string;
}

export interface PersonAuthorizationRequest {
  readonly principal: ResolvedPrincipal;
}

export type SourceDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

export interface PolicyProvider {
  authorizeSource(request: SourceAuthorizationRequest): Promise<SourceDecision>;
  /** What the person may do, with no source in question: their capabilities, the sensitive-properties grant, the restricted types and the policy version. A provider without it is read as the Community policy. */
  decidePerson?(request: PersonAuthorizationRequest): Promise<PolicyDecision>;
}
