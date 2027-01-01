import { z } from 'zod';

/** A sign-in name as it may be typed; the server compares and keeps it in lower case. */
export const SIGN_IN_NAME_PATTERN = /^[A-Za-z0-9._@-]{3,64}$/;

export const adminInviteRequestSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .refine((name) => [...name].length >= 1 && [...name].length <= 200 && !/\p{Cc}/u.test(name), 'a name is 1 to 200 characters with no control characters'),
  email: z.string().max(254).regex(z.regexes.email),
  signInName: z.string().regex(SIGN_IN_NAME_PATTERN),
  role: z.enum(['administrator', 'investigator', 'viewer']),
});
export type AdminInviteRequest = z.infer<typeof adminInviteRequestSchema>;

/** The one answer that holds the link: it is kept nowhere and no later answer gives it again. */
export const adminInviteCreatedSchema = z.strictObject({ id: z.uuid(), link: z.string().min(1).max(2048), expiresAt: z.iso.datetime() });
export type AdminInviteCreated = z.infer<typeof adminInviteCreatedSchema>;

export const ADMIN_INVITES_PAGE = 25;
/** The list leaves out invites made before this many days. */
export const ADMIN_INVITES_DAYS = 30;

/** With `issuedBy`, the page and the open count are of the invites that account issued, and the recovery links it issued are counted. */
export const adminInvitesQuerySchema = z.strictObject({ cursor: z.string().min(1).max(2048).optional(), issuedBy: z.uuid().optional() });

export const adminInviteRowSchema = z.strictObject({
  id: z.uuid(),
  email: z.string().nullable(),
  signInName: z.string(),
  role: z.enum(['administrator', 'investigator', 'viewer']),
  issuer: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('host') }), z.strictObject({ kind: z.literal('person'), name: z.string() })]),
  expiresAt: z.iso.datetime(),
  expired: z.boolean(),
  usedAt: z.iso.datetime().nullable(),
});

export const adminInvitesResponseSchema = z.strictObject({
  items: z.array(adminInviteRowSchema).max(ADMIN_INVITES_PAGE),
  open: z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal('invites') }),
  /** With `issuedBy` alone. */
  openRecoveryLinks: z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal('links') }).optional(),
  olderNotShown: z.boolean(),
  nextCursor: z.string().nullable(),
});

export type AdminInviteRow = z.infer<typeof adminInviteRowSchema>;
export type AdminInvitesResponse = z.infer<typeof adminInvitesResponseSchema>;
