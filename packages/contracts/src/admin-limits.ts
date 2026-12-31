import { z } from 'zod';

export const adminLimitKeys = ['maxPage', 'maxHops', 'timeoutMs', 'pathResultsCap', 'userConcurrency', 'sourceConcurrency', 'queueWaitMs', 'heavyOpThreshold'] as const;
export const adminLimitKeySchema = z.enum(adminLimitKeys);
export type AdminLimitKey = z.infer<typeof adminLimitKeySchema>;

/** How many saved versions one answer of the history holds. */
export const ADMIN_LIMITS_HISTORY_PAGE = 10;

export const adminLimitsQuerySchema = z.strictObject({ sourceId: z.string().min(1).max(128), cursor: z.string().min(1).max(4096).optional() });

const bound = z.number().int().nonnegative();
export const adminLimitSchema = z.strictObject({
  key: adminLimitKeySchema,
  value: bound,
  origin: z.enum(['default', 'mapping', 'saved', 'ceiling']),
  productCeiling: bound.nullable(),
  mappingCeiling: bound.nullable(),
});
export type AdminLimit = z.infer<typeof adminLimitSchema>;

/** A limit a version changed: `from` is null in the source's first saved version alone, which has nothing before it. */
export const adminLimitChangeSchema = z.strictObject({ key: adminLimitKeySchema, from: bound.nullable(), to: bound });
export type AdminLimitChange = z.infer<typeof adminLimitChangeSchema>;

export const adminLimitVersionSchema = z.strictObject({
  version: bound,
  updatedBy: z.string().nullable(),
  updatedAt: z.iso.datetime(),
  changes: z.array(adminLimitChangeSchema).max(adminLimitKeys.length),
});
export type AdminLimitVersion = z.infer<typeof adminLimitVersionSchema>;

export const adminLimitsResponseSchema = z.strictObject({
  sourceId: z.string(),
  version: bound,
  limits: z.array(adminLimitSchema).length(adminLimitKeys.length),
  history: z.strictObject({ items: z.array(adminLimitVersionSchema).max(ADMIN_LIMITS_HISTORY_PAGE), nextCursor: z.string().nullable() }),
});
export type AdminLimitsResponse = z.infer<typeof adminLimitsResponseSchema>;
