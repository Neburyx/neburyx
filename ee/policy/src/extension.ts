import type { ProfileExtension } from '@neburyx/contracts';
import { createGrantCommands } from './grants/commands.js';
import { createRolePolicy } from './role-policy.js';

/** The role policy and the commands that give and take a person's access to a source, mounted with the sign-in code when an identity mode is set. It brings no route and no migration of its own: the grants table is made by the shared migrations of `ee/`. */
export function createPolicyExtension(): ProfileExtension {
  return {
    name: 'policy',
    routeGroups: [],
    policyProvider: ({ typeRestrictionsOf }) => createRolePolicy({ typeRestrictionsOf, reveal: true }),
    commands: createGrantCommands(),
  };
}
