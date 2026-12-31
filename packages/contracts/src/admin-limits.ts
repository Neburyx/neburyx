import { z } from 'zod';

export const adminLimitKeys = ['maxPage', 'maxHops', 'timeoutMs', 'pathResultsCap', 'userConcurrency', 'sourceConcurrency', 'queueWaitMs', 'heavyOpThreshold'] as const;
export const adminLimitKeySchema = z.enum(adminLimitKeys);
export type AdminLimitKey = z.infer<typeof adminLimitKeySchema>;

export const adminLimitsQuerySchema = z.strictObject({ sourceId: z.string().min(1).max(128) });

const bound = z.number().int().nonnegative();
export const adminLimitSchema = z.strictObject({
  key: adminLimitKeySchema,
  value: bound,
  origin: z.enum(['default', 'mapping', 'saved', 'ceiling']),
  productCeiling: bound.nullable(),
  mappingCeiling: bound.nullable(),
});
export type AdminLimit = z.infer<typeof adminLimitSchema>;

export const adminLimitsResponseSchema = z.strictObject({
  sourceId: z.string(),
  version: bound,
  limits: z.array(adminLimitSchema).length(adminLimitKeys.length),
});
export type AdminLimitsResponse = z.infer<typeof adminLimitsResponseSchema>;
