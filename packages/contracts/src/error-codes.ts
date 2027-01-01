import { z } from 'zod';

export const ERROR_CODES = [
  'QUERY_BUDGET_EXCEEDED',
  'QUERY_TIMEOUT',
  'SOURCE_UNAVAILABLE',
  'SOURCE_BUSY',
  'RATE_LIMITED',
  'UNAUTHENTICATED',
  'ACCESS_DENIED',
  'CURSOR_INVALIDATED',
  'PARTIAL_RESULT',
  'EVIDENCE_NOT_AVAILABLE',
  'CONFLICTED_VIEW_VERSION',
  'CONFLICT',
  'EXPORT_FAILED',
  'ASK_UNSUPPORTED',
  'ASK_INTENT_INVALID',
  'EVIDENCE_UNAVAILABLE',
  'INVALID_REQUEST',
  'UNSUPPORTED_MEDIA_TYPE',
  'NOT_FOUND',
  'INTERNAL_ERROR',
  'SOURCE_MISMATCH',
  'AUDIT_UNAVAILABLE',
  'RETENTION_UNAVAILABLE',
  'CONTINUATION_UNAVAILABLE',
  'EVIDENCE_PACK_DAMAGED',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorCodeSchema = z.enum(ERROR_CODES);

const retainedSchema = z.number().int().nonnegative();
const requestedSchema = z.number().int().positive();

/** What a partial result keeps and what was asked for: whole counts of the operation's own items, the first strictly below the second. */
export const partialDetailsSchema = z
  .strictObject({ retained: retainedSchema, requested: requestedSchema })
  .refine(({ retained, requested }) => retained < requested, { message: 'retained must be below requested' });

/** Why a source is unavailable, sent in the details of `SOURCE_UNAVAILABLE`; each has its own sentence and says whether a retry can help (`SOURCE_UNAVAILABLE_ENTRIES`). */
export const SOURCE_UNAVAILABLE_REASONS = ['unreachable', 'authentication', 'refused', 'index-unavailable', 'index-building', 'index-failed', 'index-list-unreadable', 'repeated-timeouts', 'run-source-unavailable'] as const;

export type SourceUnavailableReason = (typeof SOURCE_UNAVAILABLE_REASONS)[number];

/** Why an update was refused with `CONFLICT`; a `CONFLICT` with no reason means the item was changed elsewhere. */
export const CONFLICT_REASONS = ['status-change-not-allowed', 'investigation-read-only', 'source-changed', 'pattern-name-taken', 'pattern-changed', 'pattern-unavailable', 'lookup-running', 'lookup-approval-expired', 'lookup-approval-used', 'lookup-changed', 'run-in-progress', 'record-no-longer-valid', 'run-not-ended', 'already-saved', 'pack-id-taken', 'pack-binding-changed', 'read-access-changed', 'setting-pinned', 'setting-no-provider', 'setting-not-configured', 'grants-changed', 'source-not-configured', 'person-disabled', 'not-editable', 'sensitive-not-allowed', 'connection-test-running', 'connection-test-too-soon', 'sign-in-name-in-use', 'invite-open', 'invite-used', 'invite-closed', 'stale-version', 'account-disabled', 'last-administrator', 'key-mismatch', 'account-active', 'recipient-not-eligible', 'team-name-in-use', 'person-not-eligible'] as const;

export type ConflictReason = (typeof CONFLICT_REASONS)[number];

/** Why a `CONFLICTED_VIEW_VERSION` is more than a newer version: the draft being saved was made from a read that showed nothing of the source, which shows something now. */
export const CONFLICTED_VIEW_VERSION_REASONS = ['read-showed-nothing'] as const;

/** Why an `ACCESS_DENIED` was given: the person's access changed since an export was made for them, or the export's source did, an AI route was called while its feature is switched off, or by a person whose role may not use AI features, or the person's access changed while an outside lookup ran, so its result is not given, or by a person whose role may not change saved patterns, or may not look up outside. */
export const ACCESS_DENIED_REASONS = ['access-changed', 'export-source-changed', 'ai-off', 'role-not-allowed', 'summary-refused', 'export-not-allowed', 'lookup-not-allowed', 'pack-access-changed', 'pack-source-changed', 'lookup-result-withheld', 'pattern-not-allowed'] as const;

export type AccessDeniedReason = (typeof ACCESS_DENIED_REASONS)[number];

/** Why `QUERY_BUDGET_EXCEEDED` is more than the page or the hops being over their bound: a ranking over a node with more relationships than the source allows a ranking to read is refused before the read. */
export const QUERY_BUDGET_EXCEEDED_REASONS = ['ranked-read-too-costly'] as const;

export type QueryBudgetExceededReason = (typeof QUERY_BUDGET_EXCEEDED_REASONS)[number];

/** The read a refused ranking offers instead, in the details of `QUERY_BUDGET_EXCEEDED`: the same ranking limited to the relationship types whose count is within the bound, or the unranked page. */
export const RANKED_READ_OFFERS = ['narrow-relationship-types', 'unranked-expand'] as const;

export type RankedReadOffer = (typeof RANKED_READ_OFFERS)[number];

/** The rules by which the gate refuses a file query of the Ask folder. */
export const FILE_QUERY_REASONS = ['file-query-text', 'file-query-intent', 'file-query-values', 'file-query-result', 'file-query-masked', 'file-query-restricted'] as const;

/** Why an `INVALID_REQUEST` is more than a malformed body: an export names more elements than one export holds, or a file query is refused (its text, its intent, its values, its result, the mask or what is hidden from the person). */
export const INVALID_REQUEST_REASONS = ['export-too-large', 'export-view-changed', 'pack-too-large', 'pattern-limit', 'pattern-personal-condition', 'pattern-masked-condition', ...FILE_QUERY_REASONS, 'continue-invalid', 'ai-notes-full', 'ai-notes-entry-too-large', 'draft-over-read-limit', 'lookup-entity-not-taken', 'lookup-nothing-to-send', 'lookup-approval-invalid', 'agent-source-mismatch', 'view-image-refused', 'password-too-short', 'password-too-long', 'password-too-common', 'code-not-correct', 'password-not-correct', 'enrolment-expired', 'sign-in-failed'] as const;

/** The three limits of one export: entities, stored relationships, and aggregated or derived relationships. */
const EXPORT_LIMIT_NAMES = ['entities', 'relationships', 'aggregates'] as const;

/** Why `ASK_UNSUPPORTED` is answered without a question being judged: Ask is not available in this build. */
export const ASK_UNSUPPORTED_REASONS = ['not-in-this-edition'] as const;

export type AskUnsupportedReason = (typeof ASK_UNSUPPORTED_REASONS)[number];

/** Why evidence packs are unavailable: this edition has none, nothing is configured, or one of the two settings is missing. */
export const EVIDENCE_UNAVAILABLE_REASONS = ['not-in-this-edition', 'not-configured', 'key-not-configured', 'store-not-configured'] as const;

export type EvidenceUnavailableReason = (typeof EVIDENCE_UNAVAILABLE_REASONS)[number];

export type InvalidRequestReason = (typeof INVALID_REQUEST_REASONS)[number];

/** Why a `RATE_LIMITED` is not the request limit: the server's queue for password hashing is full (`busy`), the account is locked (`locked`), or its password was changed too soon after the last try (`throttled`). One with no reason is the limit on requests. */
export const RATE_LIMITED_REASONS = ['busy', 'locked', 'throttled'] as const;

/** The status a read-only refusal names. */
export const READ_ONLY_STATUSES = ['closed', 'archived'] as const;

/** What a source-changed refusal names: the source now points at another database, or is no longer configured. */
export const SOURCE_CHANGED_STATES = ['repointed', 'removed'] as const;

const reasonsOf = (code: ErrorCode): readonly string[] =>
  code === 'QUERY_BUDGET_EXCEEDED' ? QUERY_BUDGET_EXCEEDED_REASONS : code === 'CONFLICT' ? CONFLICT_REASONS : code === 'CONFLICTED_VIEW_VERSION' ? CONFLICTED_VIEW_VERSION_REASONS : code === 'SOURCE_UNAVAILABLE' ? SOURCE_UNAVAILABLE_REASONS : code === 'ACCESS_DENIED' ? ACCESS_DENIED_REASONS : code === 'INVALID_REQUEST' ? INVALID_REQUEST_REASONS : code === 'ASK_UNSUPPORTED' ? ASK_UNSUPPORTED_REASONS : code === 'EVIDENCE_UNAVAILABLE' ? EVIDENCE_UNAVAILABLE_REASONS : code === 'RATE_LIMITED' ? RATE_LIMITED_REASONS : [];

export const errorDetailsSchema = z.strictObject({
  retained: retainedSchema.optional(),
  requested: requestedSchema.optional(),
  maxPage: z.number().int().positive().optional(),
  /** The most hops a run of a template may read: the lower of the template's maximum and the source's `max_hops`. */
  maxHops: z.number().int().positive().optional(),
  /** The most paths a path search may return: the source's `path_results_cap`. */
  pathResultsCap: z.number().int().positive().optional(),
  retryAfterMs: z.number().int().nonnegative().optional(),
  timeoutMs: z.number().int().positive().optional(),
  reason: z.enum([...QUERY_BUDGET_EXCEEDED_REASONS, ...SOURCE_UNAVAILABLE_REASONS, ...CONFLICT_REASONS, ...CONFLICTED_VIEW_VERSION_REASONS, ...ACCESS_DENIED_REASONS, ...INVALID_REQUEST_REASONS, ...ASK_UNSUPPORTED_REASONS, ...EVIDENCE_UNAVAILABLE_REASONS, ...RATE_LIMITED_REASONS]).optional(),
  /** What a refused ranking offers instead; only with the reason `ranked-read-too-costly`. */
  offer: z.enum(RANKED_READ_OFFERS).optional(),
  /** `<EntityType>.<property>` as the mapping names them, only with the two refusals of a pattern's condition. Never a value. */
  property: z.string().min(1).optional(),
  status: z.enum(READ_ONLY_STATUSES).optional(),
  sourceState: z.enum(SOURCE_CHANGED_STATES).optional(),
  /** The most entities, and the most relationships, one export holds. */
  maxEntities: z.number().int().positive().optional(),
  maxRelationships: z.number().int().positive().optional(),
  maxAggregates: z.number().int().positive().optional(),
  /** The most events one export of the audit log holds. */
  maxEvents: z.number().int().positive().optional(),
  /** Which of the three limits the export went over. */
  exceeded: z.enum(EXPORT_LIMIT_NAMES).optional(),
  /** How long a prepared outside lookup waits for its confirmation, in minutes; only with `lookup-approval-expired`. */
  approvalMinutes: z.number().int().positive().optional(),
  /** Whether the request of an outside lookup had left when its record could not be stored; only with `AUDIT_UNAVAILABLE`. */
  sent: z.boolean().optional(),
  /** Whether the request left, as the host knows it (`no`, `unknown` or `yes`; see `LOOKUP_DISPATCH_STATES`); only with `AUDIT_UNAVAILABLE`, and only `no` when `sent` is false, or with the reason `lookup-result-withheld`. */
  dispatched: z.enum(['no', 'unknown', 'yes']).optional(),
  /** The caller's own run that is still in progress or waiting; only with the reason `run-in-progress`. */
  runId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional(),
  /** The caller's own saved list of the same run, and when it was saved; only with the reason `already-saved`. */
  savedListId: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/).optional(),
  savedAt: z.iso.datetime().optional(),
});

export type ErrorDetails = z.infer<typeof errorDetailsSchema>;

export const errorBodySchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string().min(1),
    retryable: z.boolean(),
    traceId: z.string().min(1),
    details: errorDetailsSchema.optional(),
  })
    .refine(({ code, details }) => code !== 'PARTIAL_RESULT' || partialDetailsSchema.safeParse(details).success, { message: 'PARTIAL_RESULT carries retained and requested counts' })
    .refine(({ code, details }) => details?.reason === undefined || reasonsOf(code).some((reason) => reason === details.reason), { message: 'the reason belongs to the code' })
    .refine(({ code, details }) => (details?.maxEntities === undefined && details?.maxRelationships === undefined && details?.maxAggregates === undefined && details?.maxEvents === undefined && details?.exceeded === undefined) || (code === 'INVALID_REQUEST' && (details.reason === 'export-too-large' || details.reason === 'pack-too-large')), { message: 'only an export or a pack that is too large names its limits' })
    .refine(({ code, details }) => details?.offer === undefined || (code === 'QUERY_BUDGET_EXCEEDED' && details.reason === 'ranked-read-too-costly'), { message: 'only a ranking that is too costly names an offer' })
    .refine(({ code, details }) => details?.approvalMinutes === undefined || (code === 'CONFLICT' && details.reason === 'lookup-approval-expired'), { message: 'only an expired lookup approval names its lifetime' })
    .refine(({ code, details }) => details?.sent === undefined || code === 'AUDIT_UNAVAILABLE', { message: 'only an unrecorded action says whether it was sent' })
    .refine(({ code, details }) => details?.dispatched === undefined || (code === 'AUDIT_UNAVAILABLE' && (details.sent === true || details.dispatched === 'no')) || (code === 'ACCESS_DENIED' && details.reason === 'lookup-result-withheld'), { message: 'only an unrecorded action or a withheld lookup result says whether it was dispatched, and an unrecorded one only as no when it was not sent' })
    .refine(({ code, details }) => details?.status === undefined || (code === 'CONFLICT' && details.reason === 'investigation-read-only'), { message: 'only a read-only refusal names the status' })
    .refine(({ code, details }) => (code === 'CONFLICT' && details?.reason === 'run-in-progress') === (details?.runId !== undefined), { message: 'a run-in-progress refusal names the run, and nothing else does' })
    .refine(({ code, details }) => (code === 'CONFLICT' && details?.reason === 'already-saved') === (details?.savedListId !== undefined && details.savedAt !== undefined) && (details?.savedListId === undefined) === (details?.savedAt === undefined), { message: 'an already-saved refusal names the saved list and its time, and nothing else does' }),
});

export type ErrorResponse = z.infer<typeof errorBodySchema>;
