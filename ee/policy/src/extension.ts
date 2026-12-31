import type { ProfileExtension, SourceLimitsStore } from '@neburyx/contracts';
import { openPool } from './database.js';
import { createGrantCommands } from './grants/commands.js';
import { createSourceLimitsStore } from './limits/store.js';
import { createRolePolicy } from './role-policy.js';

const POOL_SIZE = 2;

/** The role policy, the commands that give and take a person's access to a source and the store of saved source limits, mounted with the sign-in code when an identity mode is set. It brings no route and no migration of its own: its tables are made by the shared migrations of `ee/`. */
export function createPolicyExtension(): ProfileExtension {
  let limits: SourceLimitsStore | undefined;
  return {
    name: 'policy',
    routeGroups: [],
    policyProvider: ({ typeRestrictionsOf }) => createRolePolicy({ typeRestrictionsOf, reveal: true }),
    commands: createGrantCommands(),
    sourceLimits: () => limits,
    openStores: (context) => {
      const pool = openPool({ ...context, poolSize: POOL_SIZE });
      limits = createSourceLimitsStore(pool);
      let closing: Promise<void> | undefined;
      return {
        close: () => {
          limits = undefined;
          return (closing ??= pool.end());
        },
      };
    },
  };
}
