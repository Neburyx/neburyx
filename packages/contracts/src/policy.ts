import { z } from 'zod';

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
