import { z } from 'zod';
import { roleSchema } from './me.js';

const PASSWORD_MAX_CODE_POINTS = 128;

/** The token of a link, as the fragment of its address carries it: 32 random bytes in base64url. */
const linkTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const codeSchema = z.string().regex(/^\d{6}$/);
const ticketSchema = z.string().min(1).max(512);

/**
 * A link is opened with its token alone, and finished with everything its purpose needs: an invite a password, a code and the ticket;
 * a password reset the new password and a code of the authenticator the account has; an authenticator reset the current password, a
 * code of the new authenticator and the ticket. A partial form is none of these.
 */
export const redeemLinkRequestSchema = z.union([
  z.strictObject({ token: linkTokenSchema }),
  z.strictObject({ token: linkTokenSchema, password: z.string(), code: codeSchema, ticket: ticketSchema }),
  z.strictObject({ token: linkTokenSchema, password: z.string(), code: codeSchema }),
  z.strictObject({ token: linkTokenSchema, currentPassword: z.string().refine((password) => [...password.normalize('NFC')].length <= PASSWORD_MAX_CODE_POINTS), code: codeSchema, ticket: ticketSchema }),
]);

export type RedeemLinkRequest = z.infer<typeof redeemLinkRequestSchema>;

const authenticatorSchema = z.strictObject({ key: z.string().regex(/^[A-Z2-7]{32}$/), uri: z.string().regex(/^otpauth:\/\/totp\//) });

/** What opening a live invite gives: what it is for and the key of a new authenticator, which nothing stores until the link is finished. */
export const openedInviteSchema = z.strictObject({
  purpose: z.literal('invite'),
  role: roleSchema,
  expiresAt: z.iso.datetime(),
  /** Absent for an invite issued by a command on the host. */
  issuer: z.strictObject({ name: z.string().min(1), role: roleSchema }).optional(),
  authenticator: authenticatorSchema,
  ticket: ticketSchema,
});

export type OpenedInvite = z.infer<typeof openedInviteSchema>;

/** What opening a live link gives, by what the link is for. A recovery link says nothing of the account: no name, no role. */
export const openedLinkSchema = z.discriminatedUnion('purpose', [
  openedInviteSchema,
  z.strictObject({ purpose: z.literal('password_reset'), expiresAt: z.iso.datetime() }),
  z.strictObject({ purpose: z.literal('mfa_reset'), expiresAt: z.iso.datetime(), authenticator: authenticatorSchema, ticket: ticketSchema }),
]);

export type OpenedLink = z.infer<typeof openedLinkSchema>;
