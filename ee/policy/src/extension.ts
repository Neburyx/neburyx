import type { ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from './role-policy.js';

/** The role policy, mounted with the sign-in code when an identity mode is set. It brings no route, store, command or migration of its own. */
export function createPolicyExtension(): ProfileExtension {
  return {
    name: 'policy',
    routeGroups: [],
    policyProvider: () => createRolePolicy(),
  };
}
