import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE } from '@neburyx/contracts';
import { createApiClient, type Fetcher } from './client.js';
import { READ_WAIT_MS } from './read-wait.js';

const PROOF = 'x-neburyx-proof';
const refusal = () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: ERROR_TABLE.UNAUTHENTICATED.message, retryable: false, traceId: 't' } }), { status: 401 });

function api(answer: (path: string) => Response | Promise<Response>) {
  const sent: Array<{ readonly path: string; readonly headers: Readonly<Record<string, string>>; readonly redirect: string | undefined }> = [];
  const fetcher: Fetcher = async (path, init) => {
    sent.push({ path, headers: init?.headers ?? {}, redirect: init?.redirect });
    return answer(path);
  };
  return { client: createApiClient(fetcher), sent };
}

describe('the requests made before there is a session', () => {
  const facts = () => new Response(JSON.stringify({ identityMode: 'user_based', organization: null }), { headers: { [PROOF]: 'before' } });

  it('asks for the proof with the facts and sends it with both steps', async () => {
    const { client, sent } = api((path) => (path === '/v1/auth/sign-in' ? facts() : path === '/v1/auth/local/login' ? new Response(JSON.stringify({ challenge: 'c'.repeat(43) })) : new Response(null, { status: 204 })));
    await client.openSignIn();
    const first = await client.signInWithPassword({ name: 'ada.reed', password: 'p' });
    const second = await client.signInWithCode({ challenge: 'c'.repeat(43), code: '123456' });
    expect([first.ok, second.ok]).toEqual([true, true]);
    expect(sent.map((request) => request.headers)).toEqual([{ 'x-neburyx-proof-request': '1' }, { 'content-type': 'application/json', [PROOF]: 'before' }, { 'content-type': 'application/json', [PROOF]: 'before' }]);
    expect(sent.map((request) => request.path)).toEqual(['/v1/auth/sign-in', '/v1/auth/local/login', '/v1/auth/local/mfa']);
    expect(sent.map((request) => request.redirect)).toEqual(['error', 'error', 'error']);
  });

  it('takes facts without a proof as no answer where people have a password', async () => {
    const { client } = api(() => new Response(JSON.stringify({ identityMode: 'user_based', organization: null })));
    expect(await client.openSignIn()).toEqual({ ok: false, failure: { code: 'UNEXPECTED_FAILURE' } });
  });

  it('reads a refused code step as the server said it', async () => {
    const { client } = api(refusal);
    expect(await client.signInWithCode({ challenge: 'c'.repeat(43), code: '1' })).toMatchObject({ ok: false, failure: { code: 'UNAUTHENTICATED' } });
  });
});

describe('what waits for /v1/me', () => {
  it('sends nothing else until it has answered, and nothing at all when nobody is signed in', async () => {
    let answer: (response: Response) => void = () => {};
    const { client, sent } = api((path) => (path === '/v1/me' ? new Promise<Response>((resolve) => void (answer = resolve)) : new Response('{}')));
    const me = client.getMe();
    const sources = client.getSources();
    await Promise.resolve();
    expect(sent.map((request) => request.path)).toEqual(['/v1/me']);
    answer(refusal());
    await me;
    expect(await sources).toMatchObject({ ok: false, failure: { code: 'UNAUTHENTICATED' } });
    await client.getAiStatus();
    expect(sent.map((request) => request.path)).toEqual(['/v1/me']);
  });

  it('sends what waited once a person is found', async () => {
    const me = { principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' }, edition: 'community', identityMode: 'none', sources: [] };
    const { client, sent } = api((path) => new Response(path === '/v1/me' ? JSON.stringify(me) : '{}'));
    const read = client.getMe();
    const sources = client.getSources();
    await Promise.all([read, sources]);
    expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/sources']);
  });

  it('lets a stopped request go at once, without sending it', async () => {
    const { client, sent } = api((path) => (path === '/v1/me' ? new Promise<Response>(() => {}) : new Response('{}')));
    void client.getMe();
    const stop = new AbortController();
    const sources = client.getSources(stop.signal);
    stop.abort();
    expect(await sources).toEqual({ ok: false, failure: { code: 'ABORTED' } });
    expect(sent.map((request) => request.path)).toEqual(['/v1/me']);
  });

  it('keeps nothing back for longer than a read is waited for', async () => {
    vi.useFakeTimers();
    try {
      const { client, sent } = api((path) => (path === '/v1/me' ? new Promise<Response>(() => {}) : new Response('{}')));
      void client.getMe();
      void client.getSources();
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS);
      expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/sources']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes by the newest answer of overlapping reads', async () => {
    const answers: Array<(response: Response) => void> = [];
    const { client, sent } = api((path) => (path === '/v1/me' ? new Promise<Response>((resolve) => void answers.push(resolve)) : new Response('{}')));
    const older = client.getMe();
    const newer = client.getMe();
    answers[1]?.(refusal());
    await newer;
    answers[0]?.(new Response('', { status: 502 }));
    await older;
    await client.getSources();
    expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/me']);
  });

  it('keeps the rest back when the server refuses the connection', async () => {
    const answer = () => new Response(JSON.stringify({ error: { code: 'ACCESS_DENIED', message: ERROR_TABLE.ACCESS_DENIED.message, retryable: ERROR_TABLE.ACCESS_DENIED.retryable, traceId: 't' } }), { status: 403 });
    const { client, sent } = api((path) => (path === '/v1/me' ? answer() : new Response('{}')));
    await client.getMe();
    expect(await client.getSources()).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(sent.map((request) => request.path)).toEqual(['/v1/me']);
  });

  it('keeps nothing back once a person was found, whatever a later read says', async () => {
    const me = { principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' }, edition: 'community', identityMode: 'none', sources: [] };
    const answers = [new Response(JSON.stringify(me)), refusal()];
    const { client, sent } = api((path) => (path === '/v1/me' ? (answers.shift() ?? refusal()) : new Response('{}')));
    await client.getMe();
    await client.getMe();
    await client.getSources();
    expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/me', '/v1/sources']);
  });

  it('lets the rest go when the read fails for another reason', async () => {
    const { client, sent } = api((path) => new Response('', { status: path === '/v1/me' ? 502 : 200 }));
    await client.getMe();
    await client.getSources();
    expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/sources']);
  });
});
