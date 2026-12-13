import { describe, expect, it } from 'vitest';
import { ERROR_TABLE } from '@neburyx/contracts';
import { createApiClient, type Fetcher } from './client.js';

const PROOF = 'x-neburyx-proof';
const TOKEN = 't'.repeat(43);
const OPENED = { purpose: 'invite', role: 'viewer', expiresAt: '2027-01-02T03:04:05.000Z', authenticator: { key: 'A'.repeat(32), uri: 'otpauth://totp/x' }, ticket: 'ticket' };

function api(answer: (body: string | undefined) => Response) {
  const sent: Array<{ readonly path: string; readonly headers: Readonly<Record<string, string>>; readonly redirect: string | undefined; readonly body: string | undefined }> = [];
  const fetcher: Fetcher = async (path, init) => {
    sent.push({ path, headers: init?.headers ?? {}, redirect: init?.redirect, body: init?.body as string | undefined });
    if (path === '/v1/auth/sign-in') return new Response(JSON.stringify({ identityMode: 'user_based', organization: null, syntheticData: false }), { headers: { [PROOF]: 'before' } });
    return answer(init?.body as string | undefined);
  };
  return { client: createApiClient(fetcher), sent };
}

describe('the two calls of an invite link', () => {
  it('carry the proof of the browser, in the body only the link, and are followed nowhere', async () => {
    const { client, sent } = api((body) => (body?.includes('password') === true ? new Response(null, { status: 204 }) : new Response(JSON.stringify(OPENED))));
    await client.openSignIn();
    const opened = await client.openInvite({ token: TOKEN });
    const finished = await client.finishInvite({ token: TOKEN, password: 'p', code: '123456', ticket: 'ticket' });

    expect([opened, finished.ok]).toEqual([{ ok: true, value: OPENED }, true]);
    for (const request of sent.slice(1)) {
      expect(request).toMatchObject({ path: '/v1/auth/local/links/redeem', headers: { 'content-type': 'application/json', [PROOF]: 'before' }, redirect: 'error' });
      expect(request.path).not.toContain(TOKEN);
    }
  });

  it('give a refusal as the server said it', async () => {
    const refusal = () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: ERROR_TABLE.NOT_FOUND.message, retryable: false, traceId: 't' } }), { status: 404 });
    const { client } = api(refusal);

    expect(await client.openInvite({ token: TOKEN })).toMatchObject({ ok: false, failure: { code: 'NOT_FOUND' } });
    expect(await client.finishInvite({ token: TOKEN, password: 'p', code: '123456', ticket: 'ticket' })).toMatchObject({ ok: false, failure: { code: 'NOT_FOUND' } });
  });
});
