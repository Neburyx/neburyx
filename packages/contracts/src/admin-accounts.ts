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

export const adminAccountSavedSchema = z.strictObject({ version: accountVersion });
export type AdminAccountSaved = z.infer<typeof adminAccountSavedSchema>;
