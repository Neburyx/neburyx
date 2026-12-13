import { describe, expect, it } from 'vitest';
import { createApiClient, type Fetcher } from './client.js';

const envelope = (code: string, message: string) => JSON.stringify({ error: { code, message, retryable: false, traceId: 't' } });

async function signOut(response: () => Response) {
  const sent: string[] = [];
  const fetcher: Fetcher = async (path, init) => {
    sent.push(`${init?.method ?? 'GET'} ${path}`);
    return response();
  };
  return { answer: await createApiClient(fetcher).signOut(), sent };
}

describe('the answer to a sign-out', () => {
  it('is ended on an empty success, of one POST', async () => {
    expect(await signOut(() => new Response(null, { status: 204 }))).toEqual({ answer: 'ended', sent: ['POST /v1/auth/logout'] });
  });

  it.each([
    [401, 'UNAUTHENTICATED', 'Sign in to continue.', 'no-session'],
    [403, 'ACCESS_DENIED', 'You do not have access to this.', 'refused'],
    [500, 'INTERNAL_ERROR', 'Something went wrong. Quote the trace ID if you contact support.', 'failed'],
  ])('reads %i %s as %s', async (status, code, message, answer) => {
    const { error } = JSON.parse(envelope(code, message)) as { error: unknown };
    expect((await signOut(() => new Response(JSON.stringify({ error }), { status }))).answer).toBe(answer);
  });

  it('is failed where the server is not reached', async () => {
    expect((await signOut(() => { throw new TypeError('offline'); })).answer).toBe('failed');
  });
});
