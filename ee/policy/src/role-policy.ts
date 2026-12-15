import type { Capability, PersonAuthorizationRequest, PolicyDecision, PolicyProvider, ResolvedPrincipal, SourceAuthorizationRequest, SourceDecision } from '@neburyx/contracts';

type Role = NonNullable<ResolvedPrincipal['role']>;

const ALL: readonly Capability[] = ['explore', 'save', 'export', 'ai', 'viewSensitive', 'manageUsers'];

/** What each role holds. An Investigator holds viewSensitive only with the sensitive-properties grant. */
export const ROLE_CAPABILITIES: Readonly<Record<Role, readonly Capability[]>> = {
  administrator: ALL,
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
    const capabilities = ROLE_CAPABILITIES[role].filter((capability) => capability !== 'viewSensitive');
    return {
      allowed: true,
      capabilities: grant ? [...capabilities, 'viewSensitive'] : [...capabilities],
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
