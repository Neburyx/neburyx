import { z } from 'zod';
import { roleSchema } from './me.js';

/** The token of a link, as the fragment of its address carries it: 32 random bytes in base64url. */
const linkTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** A link is opened with its token alone, and finished with everything the account needs; a partial form is neither. */
export const redeemLinkRequestSchema = z.union([
  z.strictObject({ token: linkTokenSchema }),
  z.strictObject({ token: linkTokenSchema, password: z.string(), code: z.string().regex(/^\d{6}$/), ticket: z.string().min(1).max(512) }),
]);

export type RedeemLinkRequest = z.infer<typeof redeemLinkRequestSchema>;

/** What opening a live invite gives: what it is for and the key of a new authenticator, which nothing stores until the link is finished. */
export const openedInviteSchema = z.strictObject({
  role: roleSchema,
  expiresAt: z.iso.datetime(),
  /** Absent for an invite issued by a command on the host. */
  issuer: z.strictObject({ name: z.string().min(1), role: roleSchema }).optional(),
  authenticator: z.strictObject({ key: z.string().regex(/^[A-Z2-7]{32}$/), uri: z.string().regex(/^otpauth:\/\/totp\//) }),
  ticket: z.string().min(1).max(512),
});

export type OpenedInvite = z.infer<typeof openedInviteSchema>;
