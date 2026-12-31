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
