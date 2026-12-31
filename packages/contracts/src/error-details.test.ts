import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from './error-codes.js';
import { allowedDetails, ERROR_DETAIL_KEYS } from './error-details.js';

describe('allowedDetails', () => {
  it.each([{ maxPage: '50' }, { maxPage: 0 }, { maxPage: 1.5 }, { query: 'MATCH (n)' }, 'text', 42, null, undefined])(
    'drops %j',
    (details) => {
      expect(allowedDetails('QUERY_BUDGET_EXCEEDED', details)).toBeUndefined();
    },
  );

  it('keeps only the named field of a code', () => {
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { maxPage: 50, retryAfterMs: 5, query: 'MATCH (n)' })).toEqual({ maxPage: 50 });
    expect(allowedDetails('RATE_LIMITED', { retryAfterMs: 2000, maxPage: 50 })).toEqual({ retryAfterMs: 2000 });
    expect(allowedDetails('RATE_LIMITED', { reason: 'busy', retryAfterMs: 1000 })).toEqual({ reason: 'busy', retryAfterMs: 1000 });
    expect(allowedDetails('RATE_LIMITED', { reason: 'throttled', retryAfterMs: 1000 })).toEqual({ reason: 'throttled', retryAfterMs: 1000 });
    expect(allowedDetails('RATE_LIMITED', { reason: 'code-not-correct', retryAfterMs: 1000 })).toEqual({ retryAfterMs: 1000 });
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'repeated-timeouts', retryAfterMs: 2000, maxPage: 50 })).toEqual({ reason: 'repeated-timeouts', retryAfterMs: 2000 });
  });

  it('keeps the hop cap of a refused run as a whole number, with the page maximum if both are given, and drops any other value', () => {
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { maxHops: 2 })).toEqual({ maxHops: 2 });
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { maxHops: 2, maxPage: 50, query: 'MATCH (n)' })).toEqual({ maxHops: 2, maxPage: 50 });
    for (const value of ['2', 0, 1.5, -1, null]) expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { maxHops: value })).toBeUndefined();
    expect(allowedDetails('INVALID_REQUEST', { maxHops: 2 })).toBeUndefined();
  });

  it('keeps the reason and the offer of a ranking that is too costly, and the offer only with that reason', () => {
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { reason: 'ranked-read-too-costly', offer: 'unranked-expand', query: 'MATCH (n)' })).toEqual({ reason: 'ranked-read-too-costly', offer: 'unranked-expand' });
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { offer: 'unranked-expand' })).toBeUndefined();
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { reason: 'ranked-read-too-costly', offer: 'a-query' })).toEqual({ reason: 'ranked-read-too-costly' });
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { reason: 'export-too-large' })).toBeUndefined();
    expect(allowedDetails('INVALID_REQUEST', { reason: 'export-too-large', offer: 'unranked-expand' })).toEqual({ reason: 'export-too-large' });
  });

  it('keeps the timeout of a query that timed out and drops anything else', () => {
    expect(allowedDetails('QUERY_TIMEOUT', { timeoutMs: 5000, maxPage: 50, query: 'MATCH (n)' })).toEqual({ timeoutMs: 5000 });
    expect(allowedDetails('QUERY_TIMEOUT', { timeoutMs: 0 })).toBeUndefined();
    expect(allowedDetails('QUERY_TIMEOUT', { timeoutMs: '5000' })).toBeUndefined();
    expect(allowedDetails('QUERY_BUDGET_EXCEEDED', { timeoutMs: 5000 })).toBeUndefined();
  });

  it('keeps the reason of an unavailable source when it is one of the closed set, and only for that code', () => {
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'index-building', timeoutMs: 5000 })).toEqual({ reason: 'index-building' });
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'unusable' })).toBeUndefined();
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'pool-full' })).toBeUndefined();
    expect(allowedDetails('QUERY_TIMEOUT', { reason: 'unreachable' })).toBeUndefined();
  });

  it('keeps a reason of a refused update only for CONFLICT, and a reason of an unavailable source only for that code', () => {
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'investigation-read-only' })).toBeUndefined();
    expect(allowedDetails('CONFLICT', { reason: 'unreachable' })).toBeUndefined();
    expect(allowedDetails('CONFLICT', { reason: 'repeated-timeouts', status: 'closed' })).toBeUndefined();
    expect(allowedDetails('CONFLICTED_VIEW_VERSION', { reason: 'investigation-read-only', status: 'closed' })).toBeUndefined();
  });

  it('keeps the reasons of CONFLICT and names the status only for a read-only refusal', () => {
    expect(allowedDetails('CONFLICT', { reason: 'investigation-read-only', status: 'archived', query: 'MATCH (n)' })).toEqual({ reason: 'investigation-read-only', status: 'archived' });
    expect(allowedDetails('CONFLICT', { reason: 'status-change-not-allowed' })).toEqual({ reason: 'status-change-not-allowed' });
    expect(allowedDetails('CONFLICT', { reason: 'status-change-not-allowed', status: 'closed' })).toEqual({ reason: 'status-change-not-allowed' });
    expect(allowedDetails('CONFLICT', { status: 'closed' })).toBeUndefined();
    expect(allowedDetails('CONFLICT', { reason: 'source-changed', sourceState: 'removed', status: 'closed' })).toEqual({ reason: 'source-changed', sourceState: 'removed' });
    expect(allowedDetails('CONFLICT', { reason: 'investigation-read-only', status: 'closed', sourceState: 'removed' })).toEqual({ reason: 'investigation-read-only', status: 'closed' });
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'source-changed' })).toBeUndefined();
    expect(allowedDetails('CONFLICT', { reason: 'investigation-read-only', status: 'open' })).toEqual({ reason: 'investigation-read-only' });
  });

  it('keeps the reason of ACCESS_DENIED and of INVALID_REQUEST, and the limit only for an export that is too large', () => {
    expect(allowedDetails('ACCESS_DENIED', { reason: 'access-changed', owner: 'x' })).toEqual({ reason: 'access-changed' });
    expect(allowedDetails('ACCESS_DENIED', { reason: 'export-source-changed', owner: 'x' })).toEqual({ reason: 'export-source-changed' });
    expect(allowedDetails('ACCESS_DENIED', { reason: 'unreachable' })).toBeUndefined();
    // the number an export of the audit log was refused at reaches the page, which states it
    expect(allowedDetails('INVALID_REQUEST', { reason: 'export-too-large', maxEvents: 10_000 })).toEqual({ reason: 'export-too-large', maxEvents: 10_000 });
    expect(allowedDetails('INVALID_REQUEST', { reason: 'export-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'entities' })).toEqual({ reason: 'export-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'entities' });
    expect(allowedDetails('INVALID_REQUEST', { maxEntities: 300 })).toBeUndefined();
    expect(allowedDetails('INVALID_REQUEST', { reason: 'access-changed' })).toBeUndefined();
    expect(allowedDetails('SOURCE_UNAVAILABLE', { reason: 'access-changed' })?.reason).toBeUndefined();
  });

  it('allows no field for a code that names none', () => {
    expect(allowedDetails('NOT_FOUND', { maxPage: 50 })).toBeUndefined();
  });

  it('keeps the saved list and its time of an already-saved refusal, and drops them with any other reason', () => {
    const saved = { savedListId: '00000000-0000-4000-8000-000000000001', savedAt: '2026-12-03T22:14:00.000Z' };
    expect(allowedDetails('CONFLICT', { reason: 'already-saved', ...saved, runId: '00000000-0000-4000-8000-000000000002' })).toEqual({ reason: 'already-saved', ...saved });
    expect(allowedDetails('CONFLICT', { reason: 'run-not-ended', ...saved })).toEqual({ reason: 'run-not-ended' });
    expect(allowedDetails('CONFLICT', { reason: 'already-saved', savedListId: 'not-an-id', savedAt: 'yesterday' })).toEqual({ reason: 'already-saved' });
  });

  it('names a field list for every code', () => {
    expect(Object.keys(ERROR_DETAIL_KEYS).sort()).toEqual([...ERROR_CODES].sort());
  });

  it('keeps the reason of a masked condition only with the property it names', () => {
    expect(allowedDetails('INVALID_REQUEST', { reason: 'pattern-masked-condition', property: 'Person.phone' })).toEqual({ reason: 'pattern-masked-condition', property: 'Person.phone' });
    expect(allowedDetails('INVALID_REQUEST', { reason: 'pattern-masked-condition' })).toBeUndefined();
    expect(allowedDetails('INVALID_REQUEST', { reason: 'pattern-masked-condition', property: 7 })).toBeUndefined();
    expect(allowedDetails('INVALID_REQUEST', { reason: 'pattern-personal-condition' })).toEqual({ reason: 'pattern-personal-condition' });
    expect(allowedDetails('INVALID_REQUEST', { reason: 'pattern-limit', property: 'Person.phone' })).toEqual({ reason: 'pattern-limit' });
  });
});
