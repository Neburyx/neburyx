import { adminLimitKeys } from './admin-limits.js';
import { z } from 'zod';
import { AUDIT_RESULTS } from './audit.js';
import { roleSchema } from './me.js';

export const ADMIN_AUDIT_DEFAULT_LIMIT = 25;
export const ADMIN_AUDIT_MAX_LIMIT = 100;
/** The longest range of UTC days one request may ask for. */
export const ADMIN_AUDIT_MAX_DAYS = 31;

/** The most people, or actions, a range offers to filter by. */
export const ADMIN_AUDIT_MAX_CHOICES = 200;

/** The query as sent. Dates and the limit are checked by the reader, which answers each bad value with its own error. */
export const adminAuditQuerySchema = z.strictObject({
  from: z.string().max(32).optional(),
  to: z.string().max(32).optional(),
  limit: z.string().max(16).optional(),
  cursor: z.string().min(1).max(2048).optional(),
  actorId: z.uuid().optional(),
  action: z.string().min(1).max(100).optional(),
  result: z.enum(AUDIT_RESULTS).optional(),
});

/** The most events one CSV file holds; a selection with more is refused, never cut. */
export const ADMIN_AUDIT_EXPORT_MAX_EVENTS = 10_000;

/** What a CSV file is made of: the days and filters of the list. */
export const adminAuditExportRequestSchema = z.strictObject({
  from: z.string().max(32),
  to: z.string().max(32),
  actorId: z.uuid().optional(),
  action: z.string().min(1).max(100).optional(),
  result: z.enum(AUDIT_RESULTS).optional(),
});
export type AdminAuditExportRequest = z.infer<typeof adminAuditExportRequestSchema>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const actorSchema = z.strictObject({ id: z.uuid(), name: z.string() });

/** The measures an event may state. */
export const ADMIN_AUDIT_DETAIL_FIELDS = [
  'model', 'promptId', 'promptVersion', 'tokensIn', 'tokensOut', 'cacheReadTokens', 'cacheWriteTokens', 'failureClass', 'failureCode', 'calls', 'outcome', 'elements', 'sentencesKept', 'sentencesRemoved', 'route', 'cause', 'failureKind', 'template', 'modelCalls', 'propertyValuesSent', 'intent', 'steps', 'citedElements', 'tableRowsShown', 'tableRowsDropped', 'tableRowsNotShown', 'listItemsShown', 'listItemsDropped', 'selectedElements', 'kind', 'valueKind', 'rows', 'coverage', 'codes', 'ceiling', 'tool', 'operation', 'reads', 'pages', 'timeMs', 'phase', 'state', 'reason', 'decision', 'refusedSteps', 'unconfirmedSteps', 'schemaReads', 'readLimit', 'timeLimitMs', 'stepLimit', 'rowLimit', 'referenceLimit', 'alreadyCopied', 'copied', 'notCopied', 'checksCompleted', 'checksPartial', 'checksFailed', 'checksNotRun', 'format', 'tab', 'refusal', 'columns', 'entities', 'relationships', 'maskedFields', 'nodes', 'edges', 'sizeBytes', 'missing', 'items', 'byteLimit', 'valuesCut', 'destination', 'code', 'dispatched', 'fields', 'target', 'type', 'hiddenEntityTypes', 'hiddenRelationshipTypes', 'shownEntityTypes', 'shownRelationshipTypes', 'investigations', 'month', 'signatures', 'status', 'change', 'viewSensitive', 'fromRole', 'toRole', 'fromAccount', 'toAccount', 'added', 'removed', 'teamVersion', 'personId', 'cleared', 'threadRule', 'ruleOrigin', 'clientAddress', 'settingBefore', 'settingAfter', 'settingVersion', 'durationMs',
  'limitsVersion', ...adminLimitKeys,
] as const;

/** One recorded measure of an event: a code, a count, a flag or names from the mapping. `role` is set where the measure is of one role. */
const detailSchema = z.strictObject({
  field: z.enum(ADMIN_AUDIT_DETAIL_FIELDS),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]),
  role: z.enum(['administrator', 'investigator', 'viewer']).optional(),
});

export const adminAuditEventSchema = z.strictObject({
  id: z.uuid(),
  at: z.iso.datetime(),
  actor: actorSchema,
  /** The role stored with the event: `system` for work no person asked for, none for a person with no role. */
  role: z.enum([...roleSchema.options, 'system']).nullable(),
  action: z.string().min(1),
  result: z.enum(AUDIT_RESULTS),
  caseRef: z.string().nullable(),
  source: z.strictObject({ id: z.string(), name: z.string() }).nullable(),
  /** `name` is set where the resource is a user account: the name it is told by, as for the actor. */
  resource: z.strictObject({ type: z.string(), ref: z.string().nullable(), name: z.string().optional() }).nullable(),
  details: z.array(detailSchema),
  /** Set where something is stored for the event that could not be read; nothing of it is released. */
  detailsUnavailable: z.boolean(),
});

/** What the events of the range can be narrowed to, the filters aside. `complete` is false where there are more than the list holds. */
const choicesSchema = z.strictObject({
  actors: z.strictObject({ items: z.array(actorSchema).max(ADMIN_AUDIT_MAX_CHOICES), complete: z.boolean() }),
  actions: z.strictObject({ items: z.array(z.string().min(1)).max(ADMIN_AUDIT_MAX_CHOICES), complete: z.boolean() }),
});

export const adminAuditResponseSchema = z.strictObject({
  from: day,
  to: day,
  items: z.array(adminAuditEventSchema).max(ADMIN_AUDIT_MAX_LIMIT),
  nextCursor: z.string().nullable(),
  choices: choicesSchema,
});

export type AdminAuditEvent = z.infer<typeof adminAuditEventSchema>;
export type AdminAuditDetail = z.infer<typeof detailSchema>;
export type AdminAuditResponse = z.infer<typeof adminAuditResponseSchema>;
