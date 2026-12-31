import type { AuditSink, ProfileExtension, SourceLimitsStore } from '@neburyx/contracts';
import type pg from 'pg';
import { openPool } from './database.js';
import { createGrantCommands } from './grants/commands.js';
import { changePersonGrants, readPersonGrants } from './grants/store.js';
import { createSourceLimitsStore } from './limits/store.js';
import { createRolePolicy } from './role-policy.js';

/** The connections of the console's stores: the limits, and the grants of one person at a time. */
const POOL_SIZE = 2;

/** The role policy, the commands that give and take a person's access to a source, the grants of one person as the console reads and saves them and the store of saved source limits, mounted with the sign-in code when an identity mode is set. It brings no route and no migration of its own: its tables are made by the shared migrations of `ee/`. */
export function createPolicyExtension(): ProfileExtension {
  let limits: SourceLimitsStore | undefined;
  let pool: pg.Pool | undefined;
  let writer: AuditSink | undefined;
  const opened = (): pg.Pool => {
    if (pool === undefined) throw new Error('the grants store is not open');
    return pool;
  };
  return {
    name: 'policy',
    routeGroups: [],
    policyProvider: ({ typeRestrictionsOf }) => createRolePolicy({ typeRestrictionsOf, reveal: true }),
    commands: createGrantCommands(),
    sourceLimits: () => limits,
    attachDurableAudit: (durable) => {
      writer = durable;
    },
    openStores: (context) => {
      const own = openPool({ ...context, poolSize: POOL_SIZE });
      pool = own;
      limits = createSourceLimitsStore(own);
      let closing: Promise<void> | undefined;
      return {
        close: () => {
          limits = undefined;
          return (closing ??= own.end());
        },
      };
    },
    personGrants: {
      read: async (personId) => readPersonGrants(opened(), personId),
      save: async (request) => {
        if (writer === undefined) throw new Error('no audit writer is attached');
        return changePersonGrants(opened(), request, writer);
      },
    },
  };
}
