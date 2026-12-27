import { describe, expect, it } from 'vitest';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { expectUnrecorded } from './route-calls.js';

const error = { code: 'AUDIT_UNAVAILABLE', message: 'The action could not be recorded.', retryable: true, traceId: 'trace' };
const answer = (body: object, statusCode = 503) => ({ statusCode, body: JSON.stringify(body) });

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
    ['with a marked value in its message', answer({ error: { ...error, message: marked('value') } })],
  ])('is not one %s', (_what, given) => {
    expect(() => expectUnrecorded(given)).toThrow();
  });
});
