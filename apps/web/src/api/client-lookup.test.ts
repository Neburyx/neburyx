import { ERROR_TABLE } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { found, NOT_CONFIGURED, prepared, REGISTRY } from '../lookup/lookup-fixtures.js';
import { createApiClient, type Fetcher } from './client.js';

interface Seen {
  readonly path: string;
  readonly method: string | undefined;
  readonly body: unknown;
}

function once(body: unknown, status = 200): { readonly fetcher: Fetcher; readonly seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    fetcher: async (path, init) => (seen.push({ path, method: init?.method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) }), new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })),
  };
}

describe('the outside lookup calls', () => {
  it('reads the destinations with a GET', async () => {
    const run = once({ configured: false, destinations: [] });
    expect(await createApiClient(run.fetcher).lookupDestinations('a b')).toEqual({ ok: true, value: NOT_CONFIGURED });
    expect(run.seen).toMatchObject([{ path: '/v1/lookup/destinations?sourceId=a%20b' }]);
  });

  it('prepares with the investigation, the destination and the element, and sends the mask only as given', async () => {
    const run = once(prepared());
    const request = { investigationId: 'inv-1', destinationId: REGISTRY.id, ref: { entityType: 'Registrant', stableId: 'C-1' }, mask: true };
    expect(await createApiClient(run.fetcher).lookupPrepare(request)).toEqual({ ok: true, value: prepared() });
    expect(run.seen).toEqual([{ path: '/v1/lookup/prepare', method: 'POST', body: request }]);
  });

  it('sends one confirmation with the approval and the mask of the preparation', async () => {
    const run = once(found());
    expect(await createApiClient(run.fetcher).lookupSend('token-1', false)).toEqual({ ok: true, value: found() });
    expect(run.seen).toEqual([{ path: '/v1/lookup/send', method: 'POST', body: { approvalToken: 'token-1', mask: false } }]);
  });

  it('declines an approval', async () => {
    const run = once({ denied: true });
    expect(await createApiClient(run.fetcher).lookupDeny('token-1')).toEqual({ ok: true, value: { denied: true } });
    expect(run.seen).toEqual([{ path: '/v1/lookup/deny', method: 'POST', body: { approvalToken: 'token-1' } }]);
  });

  it('refuses an answer that is not the contract, and passes a refusal of the server on', async () => {
    expect(await createApiClient(once({ outcome: 'found' }).fetcher).lookupSend('t', false)).toMatchObject({ ok: false, failure: { code: 'SCHEMA_MISMATCH' } });
    const refusal = { error: { code: 'CONFLICT', message: ERROR_TABLE.CONFLICT.message, retryable: false, traceId: 't1' } };
    expect(await createApiClient(once(refusal, 409).fetcher).lookupPrepare({ investigationId: 'i', destinationId: 'd', ref: { entityType: 'C', stableId: '1' } })).toMatchObject({ ok: false, failure: { code: 'CONFLICT' } });
  });
});
