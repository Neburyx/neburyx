import { CAPABILITIES, type Capability, type PersonAuthorizationRequest, type PolicyDecision, type PolicyProvider, type ResolvedPrincipal, type SourceAuthorizationRequest, type SourceDecision, type TypeRestrictionsOf } from '@neburyx/contracts';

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
  /** Whether a holder of the sensitive-properties grant may turn masking off. Off unless given: the application's extension does not give it, so no one may. */
  readonly reveal?: boolean;
  /**
   * What the mapping hides from each role on each source. A policy given it restricts those types and says that it enforces the rules; one not given it says nothing, so a mapping with a rule does not start under it.
   * The version this policy writes does not name what it restricts: the application ends it with a part that does, so that a record made under another rule does not compare equal.
   */
  readonly typeRestrictionsOf?: TypeRestrictionsOf;
}

const REFUSED_NO_ROLE: PolicyDecision = { allowed: false, reason: 'no-role' };
const REFUSED_NO_VERSION: PolicyDecision = { allowed: false, reason: 'policy-unavailable' };
const REFUSED_NO_GRANT: PolicyDecision = { allowed: false, reason: 'no-grant' };

export function createRolePolicy(options: RolePolicyOptions = {}): PolicyProvider {
  const sensitiveGrantOf = options.sensitiveGrantOf ?? (() => Promise.resolve(false));

  /**
   * `false` says that a request for values is not the person's to make, which is what records the attempt, with the reveal on or off. For a holder of the grant the answer is absent without the reveal, so that nothing
   * offers it to them.
   */
  const revealOf = (role: Role, grants: NonNullable<ResolvedPrincipal['grants']>): { readonly mayReveal?: boolean } => {
    if (!holdsGrantOn(role, grants)) return { mayReveal: false };
    return options.reveal === true ? { mayReveal: true } : {};
  };

  async function decide(principal: ResolvedPrincipal): Promise<PolicyDecision> {
    const { role, grantsVersion } = principal;
    if (role === null) return REFUSED_NO_ROLE;
    if (grantsVersion === undefined) return REFUSED_NO_VERSION;
    const sensitive = role === 'administrator' ? true : role === 'investigator' && (await sensitiveGrantOf(principal));
    return { ...allowedOf(role, sensitive, `${role}.g${grantsVersion}`), ...revealOf(role, principal.grants ?? []) };
  }

  async function decideSource({ principal, sourceId }: SourceAuthorizationRequest): Promise<PolicyDecision> {
    const { role, grantsVersion } = principal;
    if (role === null) return REFUSED_NO_ROLE;
    if (grantsVersion === undefined) return REFUSED_NO_VERSION;
    const grant = principal.grants?.find((each) => each.sourceId === sourceId);
    if (grant === undefined) return REFUSED_NO_GRANT;
    const sensitive = holdsGrantOn(role, [grant]);
    const decision = allowedOf(role, sensitive, `${role}.g${grantsVersion}`);
    const hidden = options.typeRestrictionsOf?.(sourceId, role);
    return {
      ...decision,
      ...(hidden === undefined ? {} : { restrictedEntityTypes: [...hidden.entityTypes], restrictedRelationshipTypes: [...hidden.relationshipTypes] }),
      ...revealOf(role, [grant]),
      policyVersion: `${decision.policyVersion}.s${sensitive ? 1 : 0}.m${decision.maskSensitive ? 1 : 0}`,
    };
  }

  return {
    ...(options.typeRestrictionsOf === undefined ? {} : { enforcesTypeRules: true as const }),
    async authorizeSource(request: SourceAuthorizationRequest): Promise<SourceDecision> {
      const decision = await decideSource(request);
      return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.reason };
    },
    decidePerson: (request: PersonAuthorizationRequest) => decide(request.principal),
    decideSource,
  };
}

/** Whether the role holds the sensitive-properties grant on one of these sources: an Administrator on any granted one, an Investigator where the grant says so, a Viewer never. */
function holdsGrantOn(role: Role, grants: NonNullable<ResolvedPrincipal['grants']>): boolean {
  return role === 'administrator' ? grants.length > 0 : role === 'investigator' && grants.some((grant) => grant.viewSensitive);
}

function allowedOf(role: Role, sensitive: boolean, policyVersion: string): Extract<PolicyDecision, { allowed: true }> {
  const held = new Set<Capability>(ROLE_CAPABILITIES[role]);
  if (sensitive) held.add('viewSensitive');
  return {
    allowed: true,
    capabilities: CAPABILITIES.filter((capability) => held.has(capability)),
    sensitiveGrant: sensitive,
    // masked by default for every role, a grant holder included
    maskSensitive: true,
    restrictedEntityTypes: [],
    restrictedRelationshipTypes: [],
    policyVersion,
  };
}
