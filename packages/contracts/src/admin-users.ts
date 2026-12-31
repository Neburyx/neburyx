import { z } from 'zod';

export const ADMIN_USERS_DEFAULT_LIMIT = 25;
export const ADMIN_USERS_MAX_LIMIT = 100;
/** A limit above the maximum is well formed here: the route refuses it as over budget, naming the maximum. */
export const adminUsersQuerySchema = z.strictObject({ limit: z.string().regex(/^[1-9]\d*$/).optional(), cursor: z.string().min(1).max(2048).optional() });

/** A source assigned to the account that the caller can read. A grant on any other source is in no answer. */
export const directorySourceSchema = z.strictObject({ sourceId: z.string(), name: z.string(), viewSensitive: z.boolean() });
export type DirectorySource = z.infer<typeof directorySourceSchema>;

export const directoryUserSchema = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  email: z.string().nullable(),
  role: z.enum(['administrator', 'investigator', 'viewer']).nullable(),
  status: z.enum(['active', 'disabled']),
  /** Null for an account that has never been active. */
  lastActiveAt: z.iso.datetime().nullable(),
  /** The name a local account signs in with; null where people sign in through the provider. */
  signInName: z.string().nullable(),
  /** Whether an active local account is locked out of sign-in now; the lock's time is not given. */
  locked: z.boolean(),
  breakGlass: z.boolean(),
  /** Raised by each change of the account's role or status; a change is made against it. */
  version: z.number().int().positive(),
  sources: z.array(directorySourceSchema),
});

export const adminUsersResponseSchema = z.strictObject({
  mode: z.enum(['user_based', 'sso']),
  items: z.array(directoryUserSchema).max(ADMIN_USERS_MAX_LIMIT),
  total: z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal('users') }),
  /** In user-based mode: how many invites can still be used. */
  openInvites: z.number().int().nonnegative().optional(),
  nextCursor: z.string().min(1).nullable(),
});

export type DirectoryUser = z.infer<typeof directoryUserSchema>;
export type AdminUsersResponse = z.infer<typeof adminUsersResponseSchema>;

/** A role's cell of the permissions table: held, not held, or held only with the person's sensitive-properties grant. */
export type RoleCell = 'yes' | 'no' | 'grant';

/** The permissions table of the Users page, in its order. It says what the policy does; a test of the policy fails when they differ. */
export const ROLE_PERMISSIONS = [
  { capability: 'explore', administrator: 'yes', investigator: 'yes', viewer: 'yes' },
  { capability: 'save', administrator: 'yes', investigator: 'yes', viewer: 'no' },
  { capability: 'export', administrator: 'yes', investigator: 'yes', viewer: 'no' },
  { capability: 'viewSensitive', administrator: 'yes', investigator: 'grant', viewer: 'no' },
  { capability: 'manageUsers', administrator: 'yes', investigator: 'no', viewer: 'no' },
] as const;
