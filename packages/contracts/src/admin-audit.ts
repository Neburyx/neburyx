import { z } from 'zod';
import { AUDIT_RESULTS } from './audit.js';
import { roleSchema } from './me.js';

export const ADMIN_AUDIT_DEFAULT_LIMIT = 25;
export const ADMIN_AUDIT_MAX_LIMIT = 100;
/** The longest range of UTC days one request may ask for. */
export const ADMIN_AUDIT_MAX_DAYS = 31;

/** The query as sent. Dates and the limit are checked by the reader, which answers each bad value with its own error. */
export const adminAuditQuerySchema = z.strictObject({
  from: z.string().max(32).optional(),
  to: z.string().max(32).optional(),
  limit: z.string().max(16).optional(),
  cursor: z.string().min(1).max(2048).optional(),
});

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const adminAuditEventSchema = z.strictObject({
  id: z.uuid(),
  at: z.iso.datetime(),
  actor: z.strictObject({ id: z.uuid(), name: z.string() }),
  /** The role stored with the event: `system` for work no person asked for, none for a person with no role. */
  role: z.enum([...roleSchema.options, 'system']).nullable(),
  action: z.string().min(1),
  result: z.enum(AUDIT_RESULTS),
  caseRef: z.string().nullable(),
  source: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
  resource: z.strictObject({ type: z.string(), ref: z.string().nullable() }).nullable(),
});

export const adminAuditResponseSchema = z.strictObject({
  from: day,
  to: day,
  items: z.array(adminAuditEventSchema).max(ADMIN_AUDIT_MAX_LIMIT),
  nextCursor: z.string().nullable(),
});

export type AdminAuditEvent = z.infer<typeof adminAuditEventSchema>;
export type AdminAuditResponse = z.infer<typeof adminAuditResponseSchema>;
