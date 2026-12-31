import { z } from 'zod';
import { adminAuditEventSchema } from './admin-audit.js';

const count = z.number().int().nonnegative();

export const ADMIN_OVERVIEW_CHANGES = 3;

/** How many accounts there are, and how many of them were active in the last `ADMIN_OVERVIEW_ACTIVE_DAYS` days. */
export const overviewUsersSchema = z.strictObject({ total: count, active: count });

/** The denied requests of the last 24 hours that the person may see, and the newest of them: who by role, never by name. */
export const overviewDeniedSchema = z.strictObject({ count, last: adminAuditEventSchema.pick({ role: true, action: true, at: true }).nullable() });

/** The successful sign-ins with the emergency account that the person may see, of the whole retained history. */
export const overviewEmergencySignInsSchema = z.strictObject({
  newest: z.strictObject({ at: z.string(), clientAddress: z.string().nullable() }).nullable(),
  /** The UTC months that hold one, newest first; empty where there is no more than the newest. */
  months: z.array(z.string()),
});

/** Each part is null when it could not be read: an unknown number is never a zero. */
export const adminOverviewResponseSchema = z.strictObject({
  users: overviewUsersSchema.nullable(),
  /** The requests of people, since 00:00 UTC, that read from a source. */
  readsToday: count.nullable(),
  denied: overviewDeniedSchema.nullable(),
  emergencySignIns: overviewEmergencySignInsSchema.nullable(),
  /** The newest changes of what the installation is set to do, as the Audit log lists them. */
  recentChanges: z.array(adminAuditEventSchema).max(ADMIN_OVERVIEW_CHANGES).nullable(),
});

export const ADMIN_OVERVIEW_ACTIVE_DAYS = 30;

export type OverviewUsers = z.infer<typeof overviewUsersSchema>;
export type OverviewEmergencySignIns = z.infer<typeof overviewEmergencySignInsSchema>;
export type OverviewDenied = z.infer<typeof overviewDeniedSchema>;
export type AdminOverviewResponse = z.infer<typeof adminOverviewResponseSchema>;
