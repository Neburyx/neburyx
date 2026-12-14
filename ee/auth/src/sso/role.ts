import type { SsoSettings } from '@neburyx/contracts';
import type { IdTokenClaims } from './provider.js';

/** Highest first. */
const ROLES = ['administrator', 'investigator', 'viewer'] as const;

export type MappedRole = (typeof ROLES)[number] | null;

export const DEFAULT_GROUPS_CLAIM = 'groups';
const MAX_ENTRIES = 1000;
const MAX_GROUP_NAME = 255;

export type GroupsClaim =
  /** No such claim, and no sign that the provider left it out. */
  | { readonly kind: 'absent' }
  | { readonly kind: 'read'; readonly groups: readonly string[] }
  /** Left out or cut by the provider, or not a list of names within the bounds: nothing of it is used. */
  | { readonly kind: 'unreadable'; readonly cause: 'left-out' | 'invalid' };

const LEFT_OUT: GroupsClaim = { kind: 'unreadable', cause: 'left-out' };
const INVALID: GroupsClaim = { kind: 'unreadable', cause: 'invalid' };

// a name the database could not keep as it is, with a NUL or half a character, is not one
const isGroupName = (value: unknown): value is string => typeof value === 'string' && value !== '' && [...value].length <= MAX_GROUP_NAME && !/[\u0000\p{Surrogate}]/u.test(value);

/** Whether the token says the provider holds the list elsewhere or cut it for its length. */
function leftOut(claims: IdTokenClaims, claim: string): boolean {
  const elsewhere = claims['_claim_names'];
  return claims['hasgroups'] === true || (typeof elsewhere === 'object' && elsewhere !== null && Object.hasOwn(elsewhere, claim));
}

/** The person's groups as the validated ID token names them: the one reading of the claim. */
export function groupsClaimOf(claims: IdTokenClaims, claim: string = DEFAULT_GROUPS_CLAIM): GroupsClaim {
  if (leftOut(claims, claim)) return LEFT_OUT;
  if (!Object.hasOwn(claims, claim)) return { kind: 'absent' };
  const value = claims[claim];
  const names = typeof value === 'string' ? [value] : value;
  return Array.isArray(names) && names.length <= MAX_ENTRIES && names.every(isGroupName) ? { kind: 'read', groups: names } : INVALID;
}

/** The highest role the groups map to, matched exactly; none is `null`. */
export function roleOf(read: GroupsClaim, roles: SsoSettings['roles']): MappedRole {
  const groups = new Set(read.kind === 'read' ? read.groups : []);
  return ROLES.find((role) => roles?.[role]?.some((name) => groups.has(name))) ?? null;
}
