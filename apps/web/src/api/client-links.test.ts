import { ERROR_TABLE } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type Fetcher } from './client.js';
import type { SessionLoss } from './session-guard.js';

const VERIFY = '/v1/auth/links/verify';
const PROOF_HEADER = 'x-neburyx-proof';
const LINK = { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1', expires: '1', signature: 'a'.repeat(43) };
const me = { principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' }, capabilities: ['explore'], edition: 'enterprise', identityMode: 'sso', sources: [{ sourceId: 'source-a', viewSensitive: true, maskedByPolicy: false, synthetic: true, canReveal: false }] };
const unauthenticated = () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: ERROR_TABLE.UNAUTHENTICATED.message, retryable: false, traceId: 't' } }), { status: 401 });

/** A client of a page where people sign in, over a transport whose `/v1/me` answers when the test says so. */
function paged(verify: () => Response) {
  const sent: { readonly path: string; readonly method: string | undefined; readonly proof: string | undefined; readonly body: string | undefined }[] = [];
  const reads: ((answer: Response) => void)[] = [];
  const transport: Fetcher = (path, init) => {
    sent.push({ path, method: init?.method, proof: init?.headers?.[PROOF_HEADER], body: typeof init?.body === 'string' ? init.body : undefined });
    if (path === '/v1/me') return new Promise((resolve) => reads.push(resolve));
    return Promise.resolve(path === VERIFY ? verify() : new Response(null, { status: 204 }));
  };
  const client = createApiClient(transport, { signInRequired: true });
  const losses: SessionLoss[] = [];
  client.sessionLost((loss) => losses.push(loss));
  const answer = (response: Response): void => reads.shift()?.(response);
  const person = (): void => answer(new Response(JSON.stringify(me), { headers: { [PROOF_HEADER]: 'p1' } }));
  return { client, sent, losses, answer, person, verifies: () => sent.filter((request) => request.path === VERIFY) };
}

const accepted = () => new Response(JSON.stringify({ outcome: 'accepted' }));

describe('the check of a link', () => {
  it('is not sent until somebody is known to be signed in, and then carries the proof of the session and the link', async () => {
    const { client, person, verifies } = paged(accepted);
    const read = client.getMe();
    const checked = client.verifyLink(LINK);
    await Promise.resolve();
    expect(verifies()).toEqual([]);
    person();
    await read;
    expect(await checked).toEqual({ ok: true, value: { outcome: 'accepted' } });
    expect(verifies()).toEqual([{ path: VERIFY, method: 'POST', proof: 'p1', body: JSON.stringify(LINK) }]);
  });

  it('is never sent for a browser that is signed out', async () => {
    const { client, answer, verifies } = paged(accepted);
    const read = client.getMe();
    const checked = client.verifyLink(LINK);
    answer(unauthenticated());
    await read;
    expect(await checked).toMatchObject({ ok: false, failure: { code: 'UNAUTHENTICATED' } });
    expect(verifies()).toEqual([]);
  });

  it('ends the session when it is refused and nobody is signed in any more', async () => {
    const { client, person, answer, losses, verifies } = paged(unauthenticated);
    const read = client.getMe();
    person();
    await read;
    const checked = client.verifyLink(LINK);
    await vi.waitFor(() => expect(verifies()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer(unauthenticated());
    expect(await checked).toMatchObject({ ok: false, failure: { code: 'UNAUTHENTICATED' } });
    expect(losses).toEqual(['ended']);
  });
});
