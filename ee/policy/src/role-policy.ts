import { CAPABILITIES, type Capability, type PersonAuthorizationRequest, type PolicyDecision, type PolicyProvider, type ResolvedPrincipal, type SourceAuthorizationRequest, type SourceDecision } from '@neburyx/contracts';

type Role = NonNullable<ResolvedPrincipal['role']>;

/** What each role holds. An Investigator holds viewSensitive only with the sensitive-properties grant. */
export const ROLE_CAPABILITIES: Readonly<Record<Role, readonly Capability[]>> = {
  administrator: CAPABILITIES,
  investigator: ['explore', 'save', 'export', 'ai'],
  viewer: ['explore'],
};

export interface RolePolicyOptions {
  /**
   * Whether the person holds the sensitive-properties grant. The policy version text names the inputs of a decision (the role and the version of the grants), so an answer here may depend on nothing else:
   * it must be a function of the principal's role and grants, which the session lookup reads. An answer that comes from anywhere else would change a decision without changing its version.
   */
  readonly sensitiveGrantOf?: (principal: ResolvedPrincipal) => Promise<boolean>;
}

const REFUSED_NO_ROLE: PolicyDecision = { allowed: false, reason: 'no-role' };
const REFUSED_NO_VERSION: PolicyDecision = { allowed: false, reason: 'policy-unavailable' };
const REFUSED_NO_GRANT: PolicyDecision = { allowed: false, reason: 'no-grant' };

export function createRolePolicy(options: RolePolicyOptions = {}): PolicyProvider {
  const sensitiveGrantOf = options.sensitiveGrantOf ?? (() => Promise.resolve(false));

  async function decide(principal: ResolvedPrincipal): Promise<PolicyDecision> {
    const { role, grantsVersion } = principal;
    if (role === null) return REFUSED_NO_ROLE;
    if (grantsVersion === undefined) return REFUSED_NO_VERSION;
    const sensitive = role === 'administrator' ? true : role === 'investigator' && (await sensitiveGrantOf(principal));
    return allowedOf(role, sensitive, `${role}.g${grantsVersion}`);
  }

  async function decideSource({ principal, sourceId }: SourceAuthorizationRequest): Promise<PolicyDecision> {
    const { role, grantsVersion } = principal;
    if (role === null) return REFUSED_NO_ROLE;
    if (grantsVersion === undefined) return REFUSED_NO_VERSION;
    const grant = principal.grants?.find((each) => each.sourceId === sourceId);
    if (grant === undefined) return REFUSED_NO_GRANT;
    const sensitive = role === 'administrator' || (role === 'investigator' && grant.viewSensitive);
    const decision = allowedOf(role, sensitive, `${role}.g${grantsVersion}`);
    return { ...decision, policyVersion: `${decision.policyVersion}.s${sensitive ? 1 : 0}.m${decision.maskSensitive ? 1 : 0}` };
  }

  return {
    async authorizeSource(request: SourceAuthorizationRequest): Promise<SourceDecision> {
      const decision = await decideSource(request);
      return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.reason };
    },
    decidePerson: (request: PersonAuthorizationRequest) => decide(request.principal),
    decideSource,
  };
}

function allowedOf(role: Role, sensitive: boolean, policyVersion: string): Extract<PolicyDecision, { allowed: true }> {
  const held = new Set<Capability>(ROLE_CAPABILITIES[role]);
  if (sensitive) held.add('viewSensitive');
  return {
    allowed: true,
    capabilities: CAPABILITIES.filter((capability) => held.has(capability)),
    sensitiveGrant: sensitive,
    // masked by default for every role; the grant does not yet let a person turn it off
    maskSensitive: true,
    restrictedEntityTypes: [],
    restrictedRelationshipTypes: [],
    policyVersion,
  };
}
