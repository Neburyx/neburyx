import { ERROR_TABLE, INVALID_REQUEST_ENTRIES } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type Fetcher } from './client.js';
import type { SessionLoss } from './session-guard.js';

const ADA = '0198c0de-0000-7000-8000-00000000000a';
const PROOF_HEADER = 'x-neburyx-proof';
const BODY = { currentPassword: 'old passphrase here', code: '123456', newPassword: 'new passphrase here' };

const me = () => ({ principal: { id: ADA, displayName: 'Ada', role: 'investigator', localAccount: true }, capabilities: ['explore'], edition: 'enterprise', identityMode: 'user_based', sources: [] });
const unauthenticated = () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: ERROR_TABLE.UNAUTHENTICATED.message, retryable: false, traceId: 't' } }), { status: 401 });
const sources = () => new Response(JSON.stringify({ items: [], nextCursor: null }));

/** A server that keeps one live session, which a change replaces; the change answers when the test lets it. */
function server() {
  let session = 'p1';
  const sent: Array<{ readonly path: string; readonly proof: string | undefined }> = [];
  let answer: (response: Response) => void = () => {};
  // the old cookie is revoked and the new one has not arrived
  let between = false;
  let held: Promise<Response> | undefined;
  const transport: Fetcher = async (path, init) => {
    const proof = init?.headers?.[PROOF_HEADER];
    sent.push({ path, proof });
    if (path === '/v1/me') {
      const kept = held;
      held = undefined;
      if (kept !== undefined) return kept;
      return between ? unauthenticated() : new Response(JSON.stringify(me()), { headers: { [PROOF_HEADER]: session } });
    }
    if (path === '/v1/me/password') return new Promise<Response>((resolve) => (answer = resolve));
    return proof === session ? sources() : unauthenticated();
  };
  const client = createApiClient(transport);
  const losses: SessionLoss[] = [];
  client.sessionLost((loss) => losses.push(loss));
  return {
    client,
    sent,
    losses,
    /** The server has replaced the session, and the browser has not heard yet. */
    replace: () => {
      session = 'p2';
      between = true;
    },
    answer: (response: Response) => {
      between = false;
      answer(response);
    },
    /** The next `/v1/me` stays unanswered; the returned function loses it on the way. */
    holdNextRead: () => {
      let lose: () => void = () => {};
      held = new Promise<Response>((_, reject) => (lose = () => reject(new TypeError('lost'))));
      return () => lose();
    },
  };
}

describe('a change of the password', () => {
  it('reads the proof of the new session before it answers, so the next request carries it', async () => {
    const { client, sent, replace, answer } = server();
    await client.getMe();
    const changing = client.changePassword(BODY);
    replace();
    answer(new Response(null, { status: 204 }));

    expect(await changing).toEqual({ ok: true, value: null });
    await client.getSources();

    expect(sent.map((request) => [request.path, request.proof])).toEqual([
      ['/v1/me', undefined],
      ['/v1/me/password', 'p1'],
      ['/v1/me', 'p1'],
      ['/v1/sources', 'p2'],
    ]);
  });

  it('judges a request turned away while the change is under way only once it is over, and sends it again', async () => {
    const { client, losses, replace, answer } = server();
    await client.getMe();
    const changing = client.changePassword(BODY);
    replace();
    const read = client.getSources();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(losses).toEqual([]);
    answer(new Response(null, { status: 204 }));

    await changing;
    expect((await read).ok).toBe(true);
    expect(losses).toEqual([]);
  });

  it('does not judge a request turned away during the change by a read of /v1/me sent before it', async () => {
    const { client, losses, replace, answer, holdNextRead } = server();
    await client.getMe();
    const lose = holdNextRead();
    // turned away before the change, so this read of /v1/me is still on its way when the session is replaced
    replace();
    const early = client.getSources();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const changing = client.changePassword(BODY);
    replace();
    const late = client.getSources();
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer(new Response(null, { status: 204 }));
    await changing;
    await new Promise((resolve) => setTimeout(resolve, 0));
    lose();

    expect((await late).ok).toBe(true);
    await early;
    expect(losses).toEqual([]);
  });

  it('gives the refusal of a change with its reason, and reads nothing more', async () => {
    const { client, sent, answer } = server();
    await client.getMe();
    const changing = client.changePassword(BODY);
    answer(new Response(JSON.stringify({ error: { code: 'INVALID_REQUEST', message: INVALID_REQUEST_ENTRIES['code-not-correct'].message, retryable: false, traceId: 't', details: { reason: 'code-not-correct' } } }), { status: 400 }));

    expect(await changing).toMatchObject({ ok: false, failure: { code: 'INVALID_REQUEST', details: { reason: 'code-not-correct' } } });
    expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/me/password']);
  });
});
