import { ERROR_TABLE } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { expectUnrecorded, missingFrom } from './route-calls.js';

describe('the count of the rows stored with an answer', () => {
  it('names a row stored less often than a call writes it', () => {
    expect(missingFrom(['b success', 'a success'], ['a success', 'b success'])).toEqual([]);
    expect(missingFrom(['a success', 'b success'], ['a success', 'a success'])).toEqual(['a success']);
    expect(missingFrom([], ['a success'])).toEqual(['a success']);
  });
});

const error = { code: 'AUDIT_UNAVAILABLE', message: ERROR_TABLE.AUDIT_UNAVAILABLE.message, retryable: true, traceId: 'trace' };
const answer = (body: object, statusCode = 503) => ({ statusCode, body: JSON.stringify(body) });
const lookup = { ...error, retryable: false, details: { sent: true, dispatched: 'yes' } };
const SENT = { sent: true, dispatched: 'yes' } as const;

describe('the answer that says an event could not be recorded', () => {
  it('is that code, retryable, and nothing else', () => {
    expect(() => expectUnrecorded(answer({ error }))).not.toThrow();
  });

  it.each([
    ['with another status', answer({ error }, 200)],
    ['with data beside the error', answer({ error, items: [{ id: 'W-1' }] })],
    ['with details in the error', answer({ error: { ...error, details: { reason: 'W-1' } } })],
    ['with another code', answer({ error: { ...error, code: 'SOURCE_UNAVAILABLE' } })],
    ['that may not be made again', answer({ error: { ...error, retryable: false } })],
    ['with another message', answer({ error: { ...error, message: 'W-1 could not be recorded.' } })],
    ['with a marked value in its message', answer({ error: { ...error, message: marked('value') } })],
    ['with no trace id', answer({ error: { ...error, traceId: '' } })],
  ])('is not one %s', (_what, given) => {
    expect(() => expectUnrecorded(given)).toThrow();
  });

  it('says of a lookup whether it left, and does not offer it again', () => {
    expect(() => expectUnrecorded(answer({ error: lookup }), 'the event', SENT)).not.toThrow();
  });

  it.each([
    ['that may be made again', { ...lookup, retryable: true }],
    ['that says nothing of the request', { ...lookup, details: undefined }],
    ['that says it did not leave', { ...lookup, details: { sent: false, dispatched: 'no' } }],
  ])('is not the one of a lookup %s', (_what, given) => {
    expect(() => expectUnrecorded(answer({ error: given }), 'the event', SENT)).toThrow();
  });
});
