import { CAPABILITIES, type Capability, type PersonAuthorizationRequest, type PolicyDecision, type PolicyProvider, type ResolvedPrincipal, type SourceAuthorizationRequest, type SourceDecision } from '@neburyx/contracts';

type Role = NonNullable<ResolvedPrincipal['role']>;

/** What each role holds. An Investigator holds viewSensitive only with the sensitive-properties grant. */
export const ROLE_CAPABILITIES: Readonly<Record<Role, readonly Capability[]>> = {
  administrator: CAPABILITIES,
  investigator: ['explore', 'save', 'export', 'ai'],
  viewer: ['explore'],
};

export interface RolePolicyOptions {
  /** Whether the person holds the sensitive-properties grant. */
  readonly sensitiveGrantOf?: (principal: ResolvedPrincipal) => Promise<boolean>;
}

const REFUSED_NO_ROLE: PolicyDecision = { allowed: false, reason: 'no-role' };
const REFUSED_NO_VERSION: PolicyDecision = { allowed: false, reason: 'policy-unavailable' };

export function createRolePolicy(options: RolePolicyOptions = {}): PolicyProvider {
  const sensitiveGrantOf = options.sensitiveGrantOf ?? (() => Promise.resolve(false));

  async function decide(principal: ResolvedPrincipal): Promise<PolicyDecision> {
    const role = principal.role;
    if (role === null) return REFUSED_NO_ROLE;
    if (principal.policyVersion === undefined) return REFUSED_NO_VERSION;
    const grant = role === 'administrator' ? true : role === 'investigator' && (await sensitiveGrantOf(principal));
    const held = new Set<Capability>(ROLE_CAPABILITIES[role]);
    if (grant) held.add('viewSensitive');
    return {
      allowed: true,
      capabilities: CAPABILITIES.filter((capability) => held.has(capability)),
      sensitiveGrant: grant,
      restrictedEntityTypes: [],
      restrictedRelationshipTypes: [],
      policyVersion: `r${principal.policyVersion}`,
    };
  }

  return {
    async authorizeSource(request: SourceAuthorizationRequest): Promise<SourceDecision> {
      const decision = await decide(request.principal);
      return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.reason };
    },
    decidePerson: (request: PersonAuthorizationRequest) => decide(request.principal),
  };
}
