import { describe, expect, it } from 'vitest';
import { ERROR_CODES, errorBodySchema, INVALID_REQUEST_REASONS, RANKED_READ_OFFERS, type InvalidRequestReason } from './error-codes.js';
import { INVALID_REQUEST_ENTRIES, QUERY_BUDGET_EXCEEDED_ENTRIES } from './error-table.js';
import { errorResponseSchema } from './error-response.js';

const TAS_CODES = [
  'QUERY_BUDGET_EXCEEDED',
  'QUERY_TIMEOUT',
  'SOURCE_UNAVAILABLE',
  'SOURCE_BUSY',
  'RATE_LIMITED',
  'ACCESS_DENIED',
  'CURSOR_INVALIDATED',
  'PARTIAL_RESULT',
  'EVIDENCE_NOT_AVAILABLE',
  'CONFLICTED_VIEW_VERSION',
  'CONFLICT',
  'EXPORT_FAILED',
  'ASK_UNSUPPORTED',
  'ASK_INTENT_INVALID',
];
const ADDED_CODES = ['INVALID_REQUEST', 'UNSUPPORTED_MEDIA_TYPE', 'NOT_FOUND', 'INTERNAL_ERROR', 'SOURCE_MISMATCH', 'AUDIT_UNAVAILABLE', 'CONTINUATION_UNAVAILABLE', 'EVIDENCE_UNAVAILABLE', 'EVIDENCE_PACK_DAMAGED', 'UNAUTHENTICATED', 'RETENTION_UNAVAILABLE'];

const validBody = { error: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-1' } };

describe('error codes', () => {
  it('hold the 14 codes of the architecture and the eleven added ones, each once', () => {
    expect([...ERROR_CODES].sort()).toEqual([...TAS_CODES, ...ADDED_CODES].sort());
  });
});

describe('ErrorResponse', () => {
  it.each([
    ['a body without a trace ID', { error: { ...validBody.error, traceId: undefined } }],
    ['an unknown code', { error: { ...validBody.error, code: 'MADE_UP' } }],
    ['an empty message', { error: { ...validBody.error, message: '' } }],
    ['a details object with an unknown field', { error: { ...validBody.error, details: { query: 'MATCH (n)' } } }],
    ['a body without the error wrapper', validBody.error],
    ['a message other than the fixed one', { error: { ...validBody.error, message: 'MATCH (n) RETURN n' } }],
    ['a retryable flag other than the fixed one', { error: { ...validBody.error, retryable: true } }],
    ['details on a code that names none', { error: { ...validBody.error, details: { maxPage: 50 } } }],
    ['details of another code', { error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again shortly.', retryable: true, traceId: 'tr-1', details: { maxPage: 50 } } }],
  ])('rejects %s', (_name, body) => {
    expect(errorResponseSchema.safeParse(body).success).toBe(false);
  });

  const conflict = { code: 'CONFLICT', retryable: false, traceId: 'tr-1' };
  const readOnlyMessage = 'This investigation is closed or archived. Reopen it to make changes.';
  const notAllowedMessage = 'An archived investigation must be reopened before it can be closed.';
  const changedMessage = 'This source now points to a different database or is no longer configured. This investigation is read-only.';
  const unavailable = { code: 'SOURCE_UNAVAILABLE', message: 'The source did not answer. Try again shortly.', retryable: true, traceId: 'tr-1' };
  const runningMessage = 'You already have a run in progress or waiting. Wait for it to end or cancel it, then start again.';
  const RUN = '0192f000-0000-7000-8000-0000000000c3';

  it.each([
    ['a source-unavailable reason on CONFLICT', { error: { ...conflict, message: 'This item was changed elsewhere. Reload to continue.', details: { reason: 'unreachable' } } }],
    ['a conflict reason on SOURCE_UNAVAILABLE', { error: { ...unavailable, details: { reason: 'investigation-read-only' } } }],
    ['a read-only reason with the plain message', { error: { ...conflict, message: 'This item was changed elsewhere. Reload to continue.', details: { reason: 'investigation-read-only', status: 'closed' } } }],
    ['a run-in-progress refusal with no run', { error: { ...conflict, message: runningMessage, details: { reason: 'run-in-progress' } } }],
    ['a run-in-progress refusal with a run that is not a UUID', { error: { ...conflict, message: runningMessage, details: { reason: 'run-in-progress', runId: 'run-1' } } }],
    ['a run on a read-only refusal', { error: { ...conflict, message: readOnlyMessage, details: { reason: 'investigation-read-only', runId: RUN } } }],
    ['a retryable run-in-progress refusal', { error: { ...conflict, retryable: true, message: runningMessage, details: { reason: 'run-in-progress', runId: RUN } } }],
    ['a status on a not-allowed reason', { error: { ...conflict, message: notAllowedMessage, details: { reason: 'status-change-not-allowed', status: 'closed' } } }],
    ['a status of open', { error: { ...conflict, message: readOnlyMessage, details: { reason: 'investigation-read-only', status: 'open' } } }],
    ['a status with no reason', { error: { ...conflict, message: 'This item was changed elsewhere. Reload to continue.', details: { status: 'closed' } } }],
    ['a source-changed reason with no source state', { error: { ...conflict, message: changedMessage, details: { reason: 'source-changed' } } }],
    ['a source-changed reason with another state', { error: { ...conflict, message: changedMessage, details: { reason: 'source-changed', sourceState: 'available' } } }],
    ['a source state on a read-only reason', { error: { ...conflict, message: readOnlyMessage, details: { reason: 'investigation-read-only', status: 'closed', sourceState: 'removed' } } }],
    ['a retryable source-changed refusal', { error: { ...conflict, retryable: true, message: changedMessage, details: { reason: 'source-changed', sourceState: 'repointed' } } }],
    ['a source-changed reason on SOURCE_UNAVAILABLE', { error: { ...unavailable, details: { reason: 'source-changed' } } }],
    ['a retryable read-only refusal', { error: { ...conflict, retryable: true, message: readOnlyMessage, details: { reason: 'investigation-read-only', status: 'closed' } } }],
  ])('rejects %s', (_name, body) => {
    expect(errorResponseSchema.safeParse(body).success).toBe(false);
  });

  it('accepts a CONFLICT with no reason and each reason with its own message', () => {
    expect(errorResponseSchema.safeParse({ error: { ...conflict, message: 'This item was changed elsewhere. Reload to continue.' } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { ...conflict, message: notAllowedMessage, details: { reason: 'status-change-not-allowed' } } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { ...conflict, message: readOnlyMessage, details: { reason: 'investigation-read-only', status: 'archived' } } }).success).toBe(true);
    // a refused run start names no status: the investigation's own page shows it
    expect(errorResponseSchema.safeParse({ error: { ...conflict, message: readOnlyMessage, details: { reason: 'investigation-read-only' } } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { ...conflict, message: runningMessage, details: { reason: 'run-in-progress', runId: RUN } } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { code: 'SOURCE_UNAVAILABLE', message: 'The source cannot be read for this run.', retryable: false, traceId: 'tr-1', details: { reason: 'run-source-unavailable' } } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { code: 'INVALID_REQUEST', message: 'The source named is not the source of this investigation.', retryable: false, traceId: 'tr-1', details: { reason: 'agent-source-mismatch' } } }).success).toBe(true);
    for (const sourceState of ['repointed', 'removed']) expect(errorResponseSchema.safeParse({ error: { ...conflict, message: changedMessage, details: { reason: 'source-changed', sourceState } } }).success).toBe(true);
  });

  it('accepts a full body, with and without details', () => {
    expect(errorResponseSchema.safeParse(validBody).success).toBe(true);
    const budget = { code: 'QUERY_BUDGET_EXCEEDED', message: 'Refine your filters to continue.', retryable: true, traceId: 'tr-1' };
    expect(errorResponseSchema.safeParse({ error: { ...budget, details: { maxPage: 50 } } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: budget }).success).toBe(true);
  });

  describe('a ranking that is too costly', () => {
    const refused = (details: object, retryable = false) => ({ error: { code: 'QUERY_BUDGET_EXCEEDED', message: QUERY_BUDGET_EXCEEDED_ENTRIES['ranked-read-too-costly'].message, retryable, traceId: 'tr-1', details } });

    it.each(RANKED_READ_OFFERS)('accepts the reason with the offer %s, with its own sentence and not retryable', (offer) => {
      expect(errorResponseSchema.safeParse(refused({ reason: 'ranked-read-too-costly', offer })).success).toBe(true);
      expect(errorResponseSchema.safeParse(refused({ reason: 'ranked-read-too-costly', offer }, true)).success).toBe(false);
    });

    it('refuses an offer that is not one of the two, a body with no offer, and an offer with another code', () => {
      expect(errorResponseSchema.safeParse(refused({ reason: 'ranked-read-too-costly', offer: 'run-a-query' })).success).toBe(false);
      expect(errorResponseSchema.safeParse(refused({ reason: 'ranked-read-too-costly' })).success).toBe(false);
      expect(errorBodySchema.safeParse({ error: { code: 'QUERY_TIMEOUT', message: 'm', retryable: true, traceId: 't', details: { offer: 'unranked-expand' } } }).success).toBe(false);
    });
  });

  describe('an unavailable source', () => {
    const unavailable = (reason: string, message: string, retryable: boolean) => ({ error: { code: 'SOURCE_UNAVAILABLE', message, retryable, traceId: 'tr-1', details: { reason } } });

    it.each([
      ['unreachable', 'The source did not answer. Try again shortly.', true],
      ['authentication', 'The source refused the login. Ask an administrator.', false],
      ['refused', 'The source does not allow this read for the login.', false],
      ['index-unavailable', 'A needed index is not there, so the read was not run.', false],
      ['index-building', 'A needed index is still building, so the read is slow. Try again later.', true],
      ['index-failed', 'A needed index failed, so the read was not run.', false],
      ['index-list-unreadable', "The source's indexes could not be listed, so the read was not run.", false],
    ])('accepts the reason %s with its own sentence and retry flag, and no other', (reason, message, retryable) => {
      expect(errorResponseSchema.safeParse(unavailable(reason, message, retryable)).success).toBe(true);
      expect(errorResponseSchema.safeParse(unavailable(reason, message, !retryable)).success).toBe(false);
      expect(errorResponseSchema.safeParse(unavailable(reason, 'The data source is not available. Try again shortly.', retryable)).success).toBe(false);
    });

    it.each([
      ['no reason', { error: { code: 'SOURCE_UNAVAILABLE', message: 'The source did not answer. Try again shortly.', retryable: true, traceId: 'tr-1' } }],
      ['the reason it no longer has, unusable', unavailable('unusable', 'The source did not answer. Try again shortly.', true)],
      ["a reason of the adapter's own", unavailable('pool-full', 'The source did not answer. Try again shortly.', true)],
      ['the sentence of another reason', unavailable('index-failed', 'A needed index is not there, so the read was not run.', false)],
    ])('refuses %s', (_name, body) => {
      expect(errorResponseSchema.safeParse(body).success).toBe(false);
    });

    it('allows a reason in the details of no other code', () => {
      const budget = { code: 'QUERY_BUDGET_EXCEEDED', message: 'Refine your filters to continue.', retryable: true, traceId: 'tr-1' };
      expect(errorResponseSchema.safeParse({ error: { ...budget, details: { reason: 'unreachable' } } }).success).toBe(false);
    });
  });

  it('accepts the timeout in the details of a timed-out query and in no other code', () => {
    const timeout = { code: 'QUERY_TIMEOUT', message: 'The source did not answer in time. Try again or refine your filters.', retryable: true, traceId: 'tr-1' };
    expect(errorResponseSchema.safeParse({ error: { ...timeout, details: { timeoutMs: 5000 } } }).success).toBe(true);
    expect(errorResponseSchema.safeParse({ error: { ...timeout, code: 'ACCESS_DENIED', details: { timeoutMs: 5000 } } }).success).toBe(false);
  });
});

describe('the INVALID_REQUEST bodies of the strict parse', () => {
  const LIMITS = { maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'entities' };
  const bodyOf = (reason: string, extra: Record<string, unknown> = {}, message?: string) => ({
    error: { code: 'INVALID_REQUEST', message: message ?? INVALID_REQUEST_ENTRIES[reason as InvalidRequestReason].message, retryable: false, traceId: 't-1', details: { reason, ...extra } },
  });

  it.each(INVALID_REQUEST_REASONS)('accepts the body of the reason %s with the details it carries', (reason) => {
    const carried = reason === 'export-too-large' || reason === 'pack-too-large' ? LIMITS : reason === 'pattern-masked-condition' ? { property: 'Person.phone' } : {};
    expect(errorResponseSchema.safeParse(bodyOf(reason, carried)).success).toBe(true);
  });

  it('takes a property on the two refusals of a pattern condition alone, and requires it of the masked one', () => {
    expect(errorResponseSchema.safeParse(bodyOf('pattern-masked-condition')).success).toBe(false);
    expect(errorResponseSchema.safeParse(bodyOf('pattern-personal-condition')).success).toBe(true);
    expect(errorResponseSchema.safeParse(bodyOf('pattern-personal-condition', { property: 'Person.phone' })).success).toBe(true);
    expect(errorResponseSchema.safeParse(bodyOf('pattern-limit', { property: 'Person.phone' })).success).toBe(false);
  });

  it.each(INVALID_REQUEST_REASONS.filter((reason) => reason !== 'export-too-large' && reason !== 'pack-too-large'))('refuses the limits of an export on the reason %s, and a limit alone', (reason) => {
    expect(errorResponseSchema.safeParse(bodyOf(reason, LIMITS)).success).toBe(false);
    expect(errorResponseSchema.safeParse(bodyOf(reason, { maxEntities: 300 })).success).toBe(false);
  });

  it('refuses pack-too-large without its limits, as export-too-large is refused', () => {
    expect(errorResponseSchema.safeParse(bodyOf('pack-too-large')).success).toBe(false);
    expect(errorResponseSchema.safeParse(bodyOf('pack-too-large', LIMITS)).success).toBe(true);
  });

  it('refuses export-too-large without its limits, with another reason\'s sentence, and with a field it does not know', () => {
    expect(errorResponseSchema.safeParse(bodyOf('export-too-large')).success).toBe(false);
    expect(errorResponseSchema.safeParse(bodyOf('export-too-large', LIMITS, INVALID_REQUEST_ENTRIES['continue-invalid'].message)).success).toBe(false);
    expect(errorResponseSchema.safeParse(bodyOf('continue-invalid', { other: 1 })).success).toBe(false);
  });
});
