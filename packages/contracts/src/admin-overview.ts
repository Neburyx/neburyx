import { z } from 'zod';

const count = z.number().int().nonnegative();

/** How many accounts there are, and how many of them were active in the last `ADMIN_OVERVIEW_ACTIVE_DAYS` days. */
export const overviewUsersSchema = z.strictObject({ total: count, active: count });

/** Each part is null when it could not be read: an unknown number is never a zero. */
export const adminOverviewResponseSchema = z.strictObject({ users: overviewUsersSchema.nullable() });

export const ADMIN_OVERVIEW_ACTIVE_DAYS = 30;

export type OverviewUsers = z.infer<typeof overviewUsersSchema>;
export type AdminOverviewResponse = z.infer<typeof adminOverviewResponseSchema>;
