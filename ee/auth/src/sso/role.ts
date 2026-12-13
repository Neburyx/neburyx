import type { SsoSettings } from '@neburyx/contracts';
import type { IdTokenClaims } from './provider.js';

/** Highest first. */
const ROLES = ['administrator', 'investigator', 'viewer'] as const;

export type MappedRole = (typeof ROLES)[number] | null;

const GROUPS_CLAIM = 'groups';

/** The person's groups, or undefined when the token carries no readable list of them or says it was cut. */
function groupsOf(claims: IdTokenClaims): readonly string[] | undefined {
  const value = claims[GROUPS_CLAIM];
  const marker = claims['_claim_names'];
  if (claims['hasgroups'] === true || (typeof marker === 'object' && marker !== null && Object.hasOwn(marker, GROUPS_CLAIM))) return undefined;
  return Array.isArray(value) && value.every((name) => typeof name === 'string') ? value : undefined;
}

/** The highest role the person's groups map to, matched exactly; none is `null`. */
export function roleOf(claims: IdTokenClaims, roles: SsoSettings['roles']): MappedRole {
  const groups = new Set(groupsOf(claims));
  return ROLES.find((role) => roles?.[role]?.some((name) => groups.has(name))) ?? null;
}
