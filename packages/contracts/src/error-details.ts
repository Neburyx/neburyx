import type { ErrorCode } from './error-codes.js';
import { ACCESS_DENIED_REASONS, ASK_UNSUPPORTED_REASONS, CONFLICT_REASONS, CONFLICTED_VIEW_VERSION_REASONS, errorDetailsSchema, EVIDENCE_UNAVAILABLE_REASONS, INVALID_REQUEST_REASONS, partialDetailsSchema, QUERY_BUDGET_EXCEEDED_REASONS, RATE_LIMITED_REASONS, SOURCE_UNAVAILABLE_REASONS, type ErrorDetails } from './error-codes.js';

type DetailKey = keyof typeof errorDetailsSchema.shape;

export const ERROR_DETAIL_KEYS: Readonly<Record<ErrorCode, readonly DetailKey[]>> = {
  QUERY_BUDGET_EXCEEDED: ['maxPage', 'maxHops', 'pathResultsCap', 'reason', 'offer'],
  QUERY_TIMEOUT: ['timeoutMs'],
  SOURCE_UNAVAILABLE: ['reason', 'retryAfterMs'],
  SOURCE_BUSY: [],
  RATE_LIMITED: ['reason', 'retryAfterMs'],
  UNAUTHENTICATED: [],
  ACCESS_DENIED: ['reason', 'dispatched'],
  CURSOR_INVALIDATED: [],
  PARTIAL_RESULT: ['retained', 'requested'],
  EVIDENCE_NOT_AVAILABLE: [],
  CONFLICTED_VIEW_VERSION: ['reason'],
  CONFLICT: ['reason', 'status', 'sourceState', 'approvalMinutes', 'runId', 'savedListId', 'savedAt', 'retryAfterMs'],
  EXPORT_FAILED: [],
  ASK_UNSUPPORTED: ['reason'],
  ASK_INTENT_INVALID: [],
  EVIDENCE_UNAVAILABLE: ['reason'],
  INVALID_REQUEST: ['reason', 'property', 'maxEntities', 'maxRelationships', 'maxAggregates', 'maxEvents', 'exceeded'],
  UNSUPPORTED_MEDIA_TYPE: [],
  NOT_FOUND: [],
  INTERNAL_ERROR: [],
  SOURCE_MISMATCH: [],
  AUDIT_UNAVAILABLE: ['sent', 'dispatched'],
  RETENTION_UNAVAILABLE: [],
  CONTINUATION_UNAVAILABLE: [],
  EVIDENCE_PACK_DAMAGED: [],
};

const REASONS_OF_CODE: Partial<Record<ErrorCode, readonly string[]>> = {
  QUERY_BUDGET_EXCEEDED: QUERY_BUDGET_EXCEEDED_REASONS,
  SOURCE_UNAVAILABLE: SOURCE_UNAVAILABLE_REASONS,
  CONFLICT: CONFLICT_REASONS,
  CONFLICTED_VIEW_VERSION: CONFLICTED_VIEW_VERSION_REASONS,
  ACCESS_DENIED: ACCESS_DENIED_REASONS,
  ASK_UNSUPPORTED: ASK_UNSUPPORTED_REASONS,
  EVIDENCE_UNAVAILABLE: EVIDENCE_UNAVAILABLE_REASONS,
  INVALID_REQUEST: INVALID_REQUEST_REASONS,
  RATE_LIMITED: RATE_LIMITED_REASONS,
};

export function allowedDetails(code: ErrorCode, details: unknown): ErrorDetails | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  if (code === 'PARTIAL_RESULT') return partialAllowed(details);
  const allowed: Record<string, number | string | boolean> = {};
  try {
    for (const key of ERROR_DETAIL_KEYS[code]) {
      const candidate = Object.getOwnPropertyDescriptor(details, key)?.value;
      const parsed = errorDetailsSchema.shape[key].safeParse(candidate);
      if (parsed.success && parsed.data !== undefined) allowed[key] = parsed.data;
    }
  } catch {
    return undefined;
  }
  if (typeof allowed['reason'] === 'string' && !REASONS_OF_CODE[code]?.includes(allowed['reason'])) delete allowed['reason'];
  if (code === 'QUERY_BUDGET_EXCEEDED' && allowed['reason'] !== 'ranked-read-too-costly') delete allowed['offer'];
  if (code === 'AUDIT_UNAVAILABLE' && allowed['sent'] !== true) delete allowed['dispatched'];
  if (code === 'ACCESS_DENIED' && allowed['reason'] !== 'lookup-result-withheld') delete allowed['dispatched'];
  if (code === 'CONFLICT' && allowed['reason'] !== 'investigation-read-only') delete allowed['status'];
  if (code === 'CONFLICT' && allowed['reason'] !== 'source-changed') delete allowed['sourceState'];
  if (code === 'CONFLICT' && allowed['reason'] !== 'lookup-approval-expired') delete allowed['approvalMinutes'];
  if (code === 'CONFLICT' && allowed['reason'] !== 'run-in-progress') delete allowed['runId'];
  if (code === 'CONFLICT' && allowed['reason'] !== 'already-saved') for (const key of ['savedListId', 'savedAt']) delete allowed[key];
  if (code === 'CONFLICT' && allowed['reason'] !== 'connection-test-too-soon') delete allowed['retryAfterMs'];
  if (code === 'INVALID_REQUEST' && allowed['reason'] !== 'export-too-large' && allowed['reason'] !== 'pack-too-large') for (const key of ['maxEntities', 'maxRelationships', 'maxAggregates', 'maxEvents', 'exceeded']) delete allowed[key];
  // the refusal of a masked condition always names its property: without one it is a plain refusal, which a client can read
  if (code === 'INVALID_REQUEST' && allowed['reason'] === 'pattern-masked-condition' && allowed['property'] === undefined) delete allowed['reason'];
  if (code === 'INVALID_REQUEST' && allowed['reason'] !== 'pattern-masked-condition' && allowed['reason'] !== 'pattern-personal-condition') delete allowed['property'];
  if (Object.keys(allowed).length === 0) return undefined;
  const parsed = errorDetailsSchema.safeParse(allowed);
  return parsed.success ? parsed.data : undefined;
}

function partialAllowed(details: object): ErrorDetails | undefined {
  try {
    const parsed = partialDetailsSchema.safeParse({
      retained: Object.getOwnPropertyDescriptor(details, 'retained')?.value,
      requested: Object.getOwnPropertyDescriptor(details, 'requested')?.value,
    });
    return parsed.success ? { retained: parsed.data.retained, requested: parsed.data.requested } : undefined;
  } catch {
    return undefined;
  }
}
