import { z } from 'zod';
import { ACCESS_DENIED_REASONS, ASK_UNSUPPORTED_REASONS, CONFLICT_REASONS, ERROR_CODES, EVIDENCE_UNAVAILABLE_REASONS, INVALID_REQUEST_REASONS, QUERY_BUDGET_EXCEEDED_REASONS, RATE_LIMITED_REASONS, errorDetailsSchema, partialDetailsSchema, READ_ONLY_STATUSES, SOURCE_CHANGED_STATES, SOURCE_UNAVAILABLE_REASONS, type ErrorCode } from './error-codes.js';
import { ERROR_DETAIL_KEYS } from './error-details.js';
import { AUDIT_EXPORT_TOO_LARGE_MESSAGE, ACCESS_DENIED_ENTRIES, ASK_UNSUPPORTED_ENTRIES, CONFLICT_ENTRIES, ERROR_TABLE, EVIDENCE_UNAVAILABLE_ENTRIES, INVALID_REQUEST_ENTRIES, QUERY_BUDGET_EXCEEDED_ENTRIES, SOURCE_UNAVAILABLE_ENTRIES } from './error-table.js';

function variantFor(code: ErrorCode): z.ZodObject {
  const { message, retryable } = ERROR_TABLE[code];
  const keys = code === 'QUERY_BUDGET_EXCEEDED' ? ERROR_DETAIL_KEYS[code].filter((key) => key !== 'reason' && key !== 'offer') : code === 'CONFLICT' || code === 'ACCESS_DENIED' || code === 'INVALID_REQUEST' || code === 'ASK_UNSUPPORTED' || code === 'EVIDENCE_UNAVAILABLE' || code === 'AUDIT_UNAVAILABLE' ? [] : ERROR_DETAIL_KEYS[code];
  const fields = Object.fromEntries(keys.map((key) => [key, code === 'RATE_LIMITED' && key === 'reason' ? z.enum(RATE_LIMITED_REASONS).optional() : errorDetailsSchema.shape[key]]));
  const shape = {
    code: z.literal(code),
    message: z.literal(message),
    retryable: z.literal(retryable),
    traceId: z.string().min(1),
  };
  if (code === 'PARTIAL_RESULT') return z.strictObject({ ...shape, details: partialDetailsSchema });
  return z.strictObject(
    keys.length > 0 ? { ...shape, details: z.strictObject(fields).optional() } : shape,
  );
}

/** An outside lookup whose record could not be stored says whether the request left; it is never retried with the same approval, so it is not retryable. */
const lookupAuditVariant = z.strictObject({
  code: z.literal('AUDIT_UNAVAILABLE'),
  message: z.literal(ERROR_TABLE.AUDIT_UNAVAILABLE.message),
  retryable: z.literal(false),
  traceId: z.string().min(1),
  // the first record failed: nothing left. The second failed: it did, and the host says whether the request was dispatched
  details: z.union([z.strictObject({ sent: z.literal(false), dispatched: z.literal('no').optional() }), z.strictObject({ sent: z.literal(true), dispatched: errorDetailsSchema.shape.dispatched.unwrap() })]),
});

/** A ranking refused before the read says why, with that reason's sentence, and always carries the read it offers instead. */
const budgetVariants = QUERY_BUDGET_EXCEEDED_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('QUERY_BUDGET_EXCEEDED'),
    message: z.literal(QUERY_BUDGET_EXCEEDED_ENTRIES[reason].message),
    retryable: z.literal(QUERY_BUDGET_EXCEEDED_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({ reason: z.literal(reason), offer: errorDetailsSchema.shape.offer.unwrap() }),
  }),
);

/** An unavailable source always says why: the reason in its details, with that reason's sentence and retry flag. */
const unavailableVariants = SOURCE_UNAVAILABLE_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('SOURCE_UNAVAILABLE'),
    message: z.literal(SOURCE_UNAVAILABLE_ENTRIES[reason].message),
    retryable: z.literal(SOURCE_UNAVAILABLE_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({ reason: z.literal(reason), ...(reason === 'repeated-timeouts' ? { retryAfterMs: errorDetailsSchema.shape.retryAfterMs } : {}) }),
  }),
);

/**
 * A refused update says why: the reason in its details, with that reason's sentence; only a read-only refusal names the status (a refused run start names none: the investigation's own page shows it), only a source-changed refusal names the
 * source state, and only the refusal of a second run of a person names that person's run.
 */
const conflictVariants = CONFLICT_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('CONFLICT'),
    message: z.literal(CONFLICT_ENTRIES[reason].message),
    retryable: z.literal(CONFLICT_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({ reason: z.literal(reason), ...(reason === 'investigation-read-only' ? { status: z.enum(READ_ONLY_STATUSES).optional() } : {}), ...(reason === 'source-changed' ? { sourceState: z.enum(SOURCE_CHANGED_STATES) } : {}), ...(reason === 'lookup-approval-expired' ? { approvalMinutes: errorDetailsSchema.shape.approvalMinutes.unwrap() } : {}), ...(reason === 'run-in-progress' ? { runId: errorDetailsSchema.shape.runId.unwrap() } : {}), ...(reason === 'already-saved' ? { savedListId: errorDetailsSchema.shape.savedListId.unwrap(), savedAt: errorDetailsSchema.shape.savedAt.unwrap() } : {}), ...(reason === 'connection-test-too-soon' ? { retryAfterMs: errorDetailsSchema.shape.retryAfterMs.unwrap() } : {}) }),
  }),
);

/** A refusal because access changed says so in its details, with its own sentence, which never says what changed; only a withheld lookup result says whether the request left. */
const accessDeniedVariants = ACCESS_DENIED_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('ACCESS_DENIED'),
    message: z.literal(ACCESS_DENIED_ENTRIES[reason].message),
    retryable: z.literal(ACCESS_DENIED_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({ reason: z.literal(reason), ...(reason === 'lookup-result-withheld' ? { dispatched: errorDetailsSchema.shape.dispatched.unwrap() } : {}) }),
  }),
);

/** An Ask call that cannot be answered here says why in its details, with that reason's sentence. */
const askUnsupportedVariants = ASK_UNSUPPORTED_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('ASK_UNSUPPORTED'),
    message: z.literal(ASK_UNSUPPORTED_ENTRIES[reason].message),
    retryable: z.literal(ASK_UNSUPPORTED_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({ reason: z.literal(reason) }),
  }),
);

/** A call that cannot be answered because evidence packs are unavailable says why in its details, with that reason's sentence. */
const evidenceUnavailableVariants = EVIDENCE_UNAVAILABLE_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('EVIDENCE_UNAVAILABLE'),
    message: z.literal(EVIDENCE_UNAVAILABLE_ENTRIES[reason].message),
    retryable: z.literal(EVIDENCE_UNAVAILABLE_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({ reason: z.literal(reason) }),
  }),
);

/** A request refused for its size (`export-too-large`) names the three limits and the one it went over in its details; every other reason of a refused request names only itself. */
const invalidRequestVariants = INVALID_REQUEST_REASONS.map((reason) =>
  z.strictObject({
    code: z.literal('INVALID_REQUEST'),
    message: z.literal(INVALID_REQUEST_ENTRIES[reason].message),
    retryable: z.literal(INVALID_REQUEST_ENTRIES[reason].retryable),
    traceId: z.string().min(1),
    details: z.strictObject({
      reason: z.literal(reason),
      ...(reason === 'export-too-large' || reason === 'pack-too-large'
        ? { maxEntities: errorDetailsSchema.shape.maxEntities.unwrap(), maxRelationships: errorDetailsSchema.shape.maxRelationships.unwrap(), maxAggregates: errorDetailsSchema.shape.maxAggregates.unwrap(), exceeded: errorDetailsSchema.shape.exceeded.unwrap() }
        : {}),
      ...(reason === 'pattern-masked-condition' ? { property: errorDetailsSchema.shape.property.unwrap() } : {}),
      // a stored pattern that no longer reads is refused with no property to name
      ...(reason === 'pattern-personal-condition' ? { property: errorDetailsSchema.shape.property } : {}),
    }),
  }),
);

/** An export of the audit log refused for its size names the one limit it has. */
const auditTooLargeVariant = z.strictObject({
  code: z.literal('INVALID_REQUEST'),
  message: z.literal(AUDIT_EXPORT_TOO_LARGE_MESSAGE),
  retryable: z.literal(INVALID_REQUEST_ENTRIES['export-too-large'].retryable),
  traceId: z.string().min(1),
  details: z.strictObject({ reason: z.literal('export-too-large'), maxEvents: errorDetailsSchema.shape.maxEvents.unwrap() }),
});

export const errorResponseSchema = z.object({
  error: z.union([...ERROR_CODES.filter((code) => code !== 'SOURCE_UNAVAILABLE').map(variantFor), ...unavailableVariants, ...budgetVariants, ...conflictVariants, ...accessDeniedVariants, ...invalidRequestVariants, ...askUnsupportedVariants, ...evidenceUnavailableVariants, lookupAuditVariant, auditTooLargeVariant]),
});
