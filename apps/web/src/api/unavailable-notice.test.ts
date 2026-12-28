import { describe, expect, it, vi } from 'vitest';
import { SOURCE_UNAVAILABLE_ENTRIES } from '@neburyx/contracts';
import { createApiClient } from './client.js';

const refusal = (code: string) => ({ error: { code, ...SOURCE_UNAVAILABLE_ENTRIES.unreachable, traceId: 'tr-1', details: { reason: 'unreachable' } } });

/** A client whose every request is answered `status` with a body of the code, and what it was told of. */
function answering(status: number, body: string) {
  const onSourceUnavailable = vi.fn();
  const client = createApiClient(() => Promise.resolve(new Response(body, { status, headers: { 'content-type': 'application/json' } })), { onSourceUnavailable });
  return { client, onSourceUnavailable };
}

const unavailable = () => answering(503, JSON.stringify(refusal('SOURCE_UNAVAILABLE')));

describe('a request answered that its source is unavailable', () => {
  it.each([
    ['a search, by the source it carries', (client: ReturnType<typeof createApiClient>) => client.searchEntities({ sourceId: 'demo', text: 'x' } as never), { sourceId: 'demo' }],
    ['an entity read, by the source in its path', (client: ReturnType<typeof createApiClient>) => client.getEntity({ sourceId: 'demo', entityType: 'kind-a', stableId: 'A-1' }), { sourceId: 'demo' }],
    ['the profile of a source', (client: ReturnType<typeof createApiClient>) => client.getProfile('demo'), { sourceId: 'demo' }],
    ['a draft write, by its investigation', (client: ReturnType<typeof createApiClient>) => client.saveDraft('inv-1', 1, {} as never), { investigationId: 'inv-1' }],
  ] as const)('tells what it reads: %s', async (_case, call, source) => {
    const h = unavailable();
    const answer = await call(h.client);
    expect(answer).toMatchObject({ ok: false, failure: { code: 'SOURCE_UNAVAILABLE' } });
    expect(h.onSourceUnavailable).toHaveBeenCalledExactlyOnceWith(source);
  });

  it.each([
    ['another refusal with the same status', 503, JSON.stringify(refusal('AUDIT_UNAVAILABLE'))],
    ['the same words with another status', 500, JSON.stringify(refusal('SOURCE_UNAVAILABLE'))],
    ['a body that is no answer of the server', 503, '<html>'],
  ])('tells nothing for %s', async (_case, status, body) => {
    const h = answering(status, body);
    await h.client.getEntity({ sourceId: 'demo', entityType: 'kind-a', stableId: 'A-1' });
    expect(h.onSourceUnavailable).not.toHaveBeenCalled();
  });
});
