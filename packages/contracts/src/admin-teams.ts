import { z } from 'zod';

export const ADMIN_TEAMS_DEFAULT_LIMIT = 25;
export const ADMIN_TEAMS_MAX_LIMIT = 100;
/** A limit above the maximum is well formed here: the route refuses it as over budget, naming the maximum. */
export const adminTeamsQuerySchema = z.strictObject({ limit: z.string().regex(/^[1-9]\d*$/).optional(), cursor: z.string().min(1).max(2048).optional() });

export const adminTeamSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  /** The accounts the Users page lists that are in the team, disabled ones included. */
  memberCount: z.number().int().nonnegative(),
  /** When a team made in the application was created; null where that was not recorded, and for a team of the identity provider. */
  createdAt: z.iso.datetime().nullable(),
  /** The latest sign-in whose token named the group of this team; null for a team made in the application. */
  syncedAt: z.iso.datetime().nullable(),
});

export const adminTeamsResponseSchema = z.strictObject({
  /** In user-based mode the teams made in the application; in single sign-on mode the copies of the provider's groups. */
  mode: z.enum(['user_based', 'sso']),
  items: z.array(adminTeamSchema).max(ADMIN_TEAMS_MAX_LIMIT),
  total: z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal('teams') }),
  nextCursor: z.string().min(1).nullable(),
});

export const adminTeamMemberSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  email: z.string().nullable(),
  /** The name a local account signs in with; null where people sign in through the provider. */
  signInName: z.string().nullable(),
  role: z.enum(['administrator', 'investigator', 'viewer']).nullable(),
  status: z.enum(['active', 'disabled']),
  /** Whether an active local account is locked out of sign-in now. */
  locked: z.boolean(),
  /** The last sign-in whose token named the group of this team; null for a team made in the application. */
  syncedAt: z.iso.datetime().nullable(),
});

export const adminTeamMembersResponseSchema = z.strictObject({
  mode: z.enum(['user_based', 'sso']),
  items: z.array(adminTeamMemberSchema).max(ADMIN_TEAMS_MAX_LIMIT),
  total: z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal('members') }),
  nextCursor: z.string().min(1).nullable(),
});

export type AdminTeam = z.infer<typeof adminTeamSchema>;
export type AdminTeamMember = z.infer<typeof adminTeamMemberSchema>;
export type AdminTeamMembersResponse = z.infer<typeof adminTeamMembersResponseSchema>;
export type AdminTeamsResponse = z.infer<typeof adminTeamsResponseSchema>;
