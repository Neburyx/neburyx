import { ACCESS_DENIED_ENTRIES, ACCESS_DENIED_REASONS, AUDIT_EXPORT_TOO_LARGE_MESSAGE, ASK_UNSUPPORTED_ENTRIES, ASK_UNSUPPORTED_REASONS, allowedDetails, EVIDENCE_UNAVAILABLE_ENTRIES, EVIDENCE_UNAVAILABLE_REASONS, CONFLICT_ENTRIES, CONFLICT_REASONS, INVALID_REQUEST_ENTRIES, INVALID_REQUEST_REASONS, QUERY_BUDGET_EXCEEDED_ENTRIES, QUERY_BUDGET_EXCEEDED_REASONS, ERROR_TABLE, SOURCE_UNAVAILABLE_ENTRIES, SOURCE_UNAVAILABLE_REASONS, type ErrorCode, type ErrorResponse, type RulesFailure, type SourceUnavailableReason } from '@neburyx/contracts';

/** Why a read could not reach a source, as the adapter tells it; a fixed tag, sent in a response only as the public reason it maps to (`unavailableReasonOf`). */
const UNAVAILABLE_REASONS = ['unreachable', 'authentication', 'credentials', 'database', 'refused', 'pool-full', 'closed'] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];
/** Why the gate refused a read that needs an index: the index is not there, is still building or failed, or the list of indexes could not be read whole. */
type IndexRefusalReason = 'index-unavailable' | 'index-building' | 'index-failed' | 'index-list-unreadable';
/**
 * What an `AppError` may be tagged with: an unavailable reason, an index refusal reason on the `SOURCE_UNAVAILABLE` of a read refused before any data was read, `read-failed` on the `INTERNAL_ERROR`
 * of a read the adapter could not run, `read-cut` on the `INTERNAL_ERROR` of a read of a template that is not paged and returned more rows than its limit, or `unreadable-node` or `unreadable-edge` on the
 * `INTERNAL_ERROR` of an entity read whose row the normalizer left out; and `run-source-unavailable` on the `SOURCE_UNAVAILABLE` of an agent run whose source cannot be read, which says nothing about why.
 */
export type ErrorReason = UnavailableReason | IndexRefusalReason | 'repeated-timeouts' | 'request-deadline' | 'run-source-unavailable' | 'read-failed' | 'read-cut' | 'unreadable-node' | 'unreadable-edge';

/** The reason a `SOURCE_UNAVAILABLE` gives the person: the adapter's `database`, `pool-full` and `closed`, any other tag and none are `unreachable`, and `credentials` is `authentication`. */
export function unavailableReasonOf(reason: ErrorReason | undefined): SourceUnavailableReason {
  switch (reason) {
    case 'authentication':
    case 'credentials':
      return 'authentication';
    case 'refused':
    case 'repeated-timeouts':
    case 'index-unavailable':
    case 'index-building':
    case 'index-failed':
    case 'index-list-unreadable':
    case 'run-source-unavailable':
      return reason;
    default:
      return 'unreachable';
  }
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly reason: ErrorReason | undefined;

  constructor(code: ErrorCode, details?: unknown, reason?: ErrorReason) {
    super(code);
    this.code = code;
    this.details = details;
    this.reason = reason;
  }
}

/** A type hidden from the person, or one the source does not declare: answered `NOT_FOUND` so the answer does not say access is the reason, while the event of the read says `denied`. */
export class HiddenTypeRefusal extends AppError {
  constructor() {
    super('NOT_FOUND');
  }
}

/** The record of the type rules does not let this process serve the source. A type of its own: it is no outage of the source, so nothing stored is served in its place and no verdict about the source is made of it. */
export abstract class RulesRefusal extends AppError {
  /** What an extension reads, which holds no copy of this class. */
  abstract readonly rulesFailure: RulesFailure;
}

/** The recorded rules of the source are not the ones this process holds: a person who may read the source is told it cannot be reached. */
export class UnrecordedRules extends RulesRefusal {
  readonly rulesFailure = 'unrecorded';

  constructor() {
    super('SOURCE_UNAVAILABLE', undefined, 'unreachable');
  }
}

/** The record could not be read, so nothing says that the rules of this process are the recorded ones: a failure of the database. */
export class UnreadTypeRules extends RulesRefusal {
  readonly rulesFailure = 'unread';

  constructor() {
    super('INTERNAL_ERROR');
  }
}

/** The row of one source in the record is of another shape: nothing is known of its rules, and the record of every other source is read as before. */
export class UnreadSourceRules extends UnreadTypeRules {}

/**
 * The request was cancelled by the client (its connection closed before the answer). It is not an `AppError` and has no error code: nobody is left to read an answer, so the route writes none,
 * and the gate passes it on unchanged and audits it as a failed read.
 */
export class RequestCancelled extends Error {
  constructor() {
    super('REQUEST_CANCELLED');
    this.name = 'RequestCancelled';
  }
}

/** The body of an error. A `SOURCE_UNAVAILABLE` always carries its reason, taken from the details (`unreachable` when they name none), with that reason's sentence and retry flag. */
export function errorResponse(code: ErrorCode, traceId: string, details?: unknown): ErrorResponse {
  const allowed = allowedDetails(code, details);
  if (code === 'SOURCE_UNAVAILABLE') {
    const reason = SOURCE_UNAVAILABLE_REASONS.find((candidate) => candidate === allowed?.reason) ?? 'unreachable';
    // only the breaker's reason has a wait to give
    const wait = reason === 'repeated-timeouts' ? allowed?.retryAfterMs : undefined;
    return { error: { code, ...SOURCE_UNAVAILABLE_ENTRIES[reason], traceId, details: { reason, ...(wait === undefined ? {} : { retryAfterMs: wait }) } } };
  }
  const budgetReason = QUERY_BUDGET_EXCEEDED_REASONS.find((candidate) => candidate === allowed?.reason);
  if (code === 'QUERY_BUDGET_EXCEEDED' && budgetReason !== undefined) {
    return { error: { code, ...QUERY_BUDGET_EXCEEDED_ENTRIES[budgetReason], traceId, details: allowed } };
  }
  const conflictReason = CONFLICT_REASONS.find((candidate) => candidate === allowed?.reason);
  if (code === 'CONFLICT' && conflictReason !== undefined) {
    return { error: { code, ...CONFLICT_ENTRIES[conflictReason], traceId, details: allowed } };
  }
  const accessDeniedReason = ACCESS_DENIED_REASONS.find((candidate) => candidate === allowed?.reason);
  if (code === 'ACCESS_DENIED' && accessDeniedReason !== undefined) {
    return { error: { code, ...ACCESS_DENIED_ENTRIES[accessDeniedReason], traceId, details: allowed } };
  }
  const askUnsupportedReason = ASK_UNSUPPORTED_REASONS.find((candidate) => candidate === allowed?.reason);
  if (code === 'ASK_UNSUPPORTED' && askUnsupportedReason !== undefined) {
    return { error: { code, ...ASK_UNSUPPORTED_ENTRIES[askUnsupportedReason], traceId, details: allowed } };
  }
  const evidenceUnavailableReason = EVIDENCE_UNAVAILABLE_REASONS.find((candidate) => candidate === allowed?.reason);
  if (code === 'EVIDENCE_UNAVAILABLE' && evidenceUnavailableReason !== undefined) {
    return { error: { code, ...EVIDENCE_UNAVAILABLE_ENTRIES[evidenceUnavailableReason], traceId, details: allowed } };
  }
  const invalidReason = INVALID_REQUEST_REASONS.find((candidate) => candidate === allowed?.reason);
  if (code === 'INVALID_REQUEST' && invalidReason !== undefined) {
    // the audit log's export shares the reason of a view's, whose advice it cannot take
    const worded = allowed?.maxEvents === undefined ? {} : { message: AUDIT_EXPORT_TOO_LARGE_MESSAGE };
    return { error: { code, ...INVALID_REQUEST_ENTRIES[invalidReason], ...worded, traceId, details: allowed } };
  }
  const { message, retryable } = ERROR_TABLE[code];
  if (code === 'AUDIT_UNAVAILABLE' && allowed?.sent !== undefined) return { error: { code, message, retryable: false, traceId, details: allowed } };
  return { error: { code, message, retryable, traceId, ...(allowed ? { details: allowed } : {}) } };
}

export function errorStatus(code: ErrorCode): number {
  return ERROR_TABLE[code].status;
}

export function codeForFailure(error: unknown): ErrorCode {
  try {
    if (error instanceof AppError) return error.code;
    const status = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined;
    if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
    if (status === 404) return 'NOT_FOUND';
    if (typeof status === 'number' && status >= 400 && status < 500) return 'INVALID_REQUEST';
  } catch {
    return 'INTERNAL_ERROR';
  }
  return 'INTERNAL_ERROR';
}

/** The details an error is answered with; for `SOURCE_UNAVAILABLE`, the public reason its tag maps to. */
export function detailsOf(error: unknown): unknown {
  try {
    if (!(error instanceof AppError)) return undefined;
    if (error.code !== 'SOURCE_UNAVAILABLE') return error.details;
    const reason = unavailableReasonOf(error.reason);
    const wait = reason === 'repeated-timeouts' && typeof error.details === 'object' && error.details !== null && 'retryAfterMs' in error.details ? error.details.retryAfterMs : undefined;
    return { reason, ...(wait === undefined ? {} : { retryAfterMs: wait }) };
  } catch {
    return undefined;
  }
}
