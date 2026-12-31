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
  sources: z.array(directorySourceSchema),
});

export const adminUsersResponseSchema = z.strictObject({
  mode: z.enum(['user_based', 'sso']),
  items: z.array(directoryUserSchema).max(ADMIN_USERS_MAX_LIMIT),
  total: z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal('users') }),
  nextCursor: z.string().min(1).nullable(),
});

export type DirectoryUser = z.infer<typeof directoryUserSchema>;
export type AdminUsersResponse = z.infer<typeof adminUsersResponseSchema>;
