import { z } from 'zod';

const accountVersion = z.number().int().positive();

export const adminRoleRequestSchema = z.strictObject({
  role: z.enum(['administrator', 'investigator', 'viewer']),
  /** The version the change was made against. */
  expectedVersion: accountVersion,
});
export type AdminRoleRequest = z.infer<typeof adminRoleRequestSchema>;

/** Disable and enable take only the version the change was made against. */
export const adminStatusRequestSchema = z.strictObject({ expectedVersion: accountVersion });
export type AdminStatusRequest = z.infer<typeof adminStatusRequestSchema>;

/** Who receives the investigations of a disabled account, and the version of that account the change was made against. */
export const adminTransferRequestSchema = z.strictObject({ toUserId: z.uuid(), expectedVersion: accountVersion });
export type AdminTransferRequest = z.infer<typeof adminTransferRequestSchema>;

export const adminAccountSavedSchema = z.strictObject({ version: accountVersion });
export type AdminAccountSaved = z.infer<typeof adminAccountSavedSchema>;

/** A recovery link takes nothing but whose it is, which the address says. */
export const adminRecoveryRequestSchema = z.strictObject({});
export type AdminRecoveryRequest = z.infer<typeof adminRecoveryRequestSchema>;

/** The link, in the one answer that ever holds it. */
export const adminRecoveryLinkSchema = z.strictObject({ link: z.string().min(1).max(2048), expiresAt: z.iso.datetime() });
export type AdminRecoveryLink = z.infer<typeof adminRecoveryLinkSchema>;
