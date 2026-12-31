import { describe, expect, it, vi } from 'vitest';
import { ERROR_TABLE } from '@neburyx/contracts';
import { createApiClient, type Fetcher } from './client.js';
import { READ_WAIT_MS } from './read-wait.js';

const PROOF = 'x-neburyx-proof';
const refusal = () => new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: ERROR_TABLE.UNAUTHENTICATED.message, retryable: false, traceId: 't' } }), { status: 401 });

function api(answer: (path: string) => Response | Promise<Response>, signInRequired = false) {
  const sent: Array<{ readonly path: string; readonly headers: Readonly<Record<string, string>>; readonly redirect: string | undefined }> = [];
  const fetcher: Fetcher = async (path, init) => {
    sent.push({ path, headers: init?.headers ?? {}, redirect: init?.redirect });
    return answer(path);
  };
  return { client: createApiClient(fetcher, { signInRequired }), sent };
}

describe('the requests made before there is a session', () => {
  const facts = () => new Response(JSON.stringify({ identityMode: 'user_based', organization: null, syntheticData: false }), { headers: { [PROOF]: 'before' } });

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
    const { client } = api(() => new Response(JSON.stringify({ identityMode: 'user_based', organization: null, syntheticData: false })));
    expect(await client.openSignIn()).toEqual({ ok: false, failure: { code: 'UNEXPECTED_FAILURE' } });
  });

  it('reads a refused code step as the server said it', async () => {
    const { client } = api(refusal);
    expect(await client.signInWithCode({ challenge: 'c'.repeat(43), code: '1' })).toMatchObject({ ok: false, failure: { code: 'UNAUTHENTICATED' } });
  });
});

const ME = { principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' }, capabilities: ['explore'], edition: 'community', identityMode: 'none', sources: [] };
const found = () => new Response(JSON.stringify(ME));
const other = () => new Response('{}');

describe('what waits for /v1/me where people sign in', () => {
  const signIn = (answer: (path: string) => Response | Promise<Response>) => api(answer, true);
  const paths = (sent: ReadonlyArray<{ readonly path: string }>) => sent.map((request) => request.path);

  it('sends no read of saved work or data for a person with no role, and still lets them sign out', async () => {
    const roleless = () => new Response(JSON.stringify({ ...ME, identityMode: 'sso', principal: { ...ME.principal, role: null } }));
    const { client, sent } = signIn((path) => (path === '/v1/me' ? roleless() : new Response(null, { status: 204 })));
    const before = client.getSources();
    await client.getMe();
    expect(await before).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(await client.getAiStatus()).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(await client.signOut()).toBe('ended');
    expect(paths(sent)).toEqual(['/v1/me', '/v1/auth/logout']);
  });

  const sso = (sources: readonly unknown[]) => () => new Response(JSON.stringify({ ...ME, identityMode: 'sso', sources }));
  it.each(['user_based', 'sso'] as const)('allows only the empty administrative list in %s mode when an Administrator has no grant', async (identityMode) => {
    const { client, sent } = signIn((path) => {
      if (path === '/v1/me') return new Response(JSON.stringify({ ...ME, identityMode, principal: { ...ME.principal, role: 'administrator' }, sources: [] }));
      return new Response(JSON.stringify({ items: [], nextCursor: null }));
    });
    const list = client.getAdminSources(undefined);
    await client.getMe();
    expect(await list).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    expect((await client.getSources()).ok).toBe(false);
    expect((await client.getAiStatus()).ok).toBe(false);
    expect(paths(sent)).toEqual(['/v1/me', '/v1/admin/sources']);
  });

  it('sends the user directory and its later pages for an Administrator with no grant', async () => {
    const answer = { mode: 'sso', items: [], total: { value: 0, quality: 'exact', scope: 'users' }, nextCursor: null };
    const { client, sent } = signIn((path) => new Response(JSON.stringify(path === '/v1/me' ? { ...ME, identityMode: 'sso', principal: { ...ME.principal, role: 'administrator' }, sources: [] } : answer)));
    const first = client.getAdminUsers(undefined);
    await client.getMe();
    expect((await first).ok).toBe(true);
    expect((await client.getAdminUsers('later')).ok).toBe(true);
    expect((await client.getSources()).ok).toBe(false);
    expect(paths(sent)).toEqual(['/v1/me', '/v1/admin/users', '/v1/admin/users?cursor=later']);
  });

  it('sends the model connection test for an Administrator with no grant', async () => {
    const { client, sent } = signIn((path) => new Response(JSON.stringify(path === '/v1/me' ? { ...ME, identityMode: 'sso', principal: { ...ME.principal, role: 'administrator' }, sources: [] } : { testedAt: null, outcomes: [] })));
    const tested = client.testAiConnection();
    await client.getMe();
    expect((await tested).ok).toBe(true);
    expect(paths(sent)).toEqual(['/v1/me', '/v1/admin/ai-data/connection-test']);
  });

  it('sends the invites, their later pages, an invite and a revoke for an Administrator with no grant', async () => {
    const { client, sent } = signIn((path) => new Response(JSON.stringify(path === '/v1/me' ? { ...ME, identityMode: 'user_based', principal: { ...ME.principal, role: 'administrator' }, sources: [] } : {})));
    await client.getMe();
    await client.getAdminInvites(undefined);
    await client.getAdminInvites('next');
    await client.postAdminInvite({ name: 'Ada Example', email: 'ada@example.test', signInName: 'ada.example', role: 'viewer' });
    await client.revokeAdminInvite('one');
    expect(paths(sent)).toEqual(['/v1/me', '/v1/admin/invites', '/v1/admin/invites?cursor=next', '/v1/admin/users', '/v1/admin/invites/one']);
  });

  it('sends the overview for an Administrator with no grant', async () => {
    const { client, sent } = signIn((path) => new Response(JSON.stringify(path === '/v1/me' ? { ...ME, identityMode: 'sso', principal: { ...ME.principal, role: 'administrator' }, sources: [] } : { users: { total: 1, active: 1 }, readsToday: 0, denied: { count: 0, last: null }, recentChanges: [], emergencySignIns: { newest: null, months: [] } })));
    const first = client.getAdminOverview();
    await client.getMe();
    expect((await first).ok).toBe(true);
    expect(paths(sent)).toEqual(['/v1/me', '/v1/admin/overview']);
  });

  const ONE = { sourceId: 'alpha', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true };

  it('sends no read of saved work or data for a person with no source, and still lets them sign out', async () => {
    const { client, sent } = signIn((path) => (path === '/v1/me' ? sso([])() : new Response(null, { status: 204 })));
    const before = client.getSources();
    await client.getMe();
    expect(await before).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(await client.getAiStatus()).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(await client.signOut()).toBe('ended');
    expect(paths(sent)).toEqual(['/v1/me', '/v1/auth/logout']);
  });

  it('releases everything once a later read finds a source, and keeps nothing back when a grant goes afterwards', async () => {
    let held: readonly unknown[] = [];
    const { client, sent } = signIn((path) => (path === '/v1/me' ? sso(held)() : other()));
    await client.getMe();
    await client.getSources();
    held = [ONE];
    await client.getMe();
    await client.getSources();
    held = [];
    await client.getMe();
    await client.getSources();
    expect(paths(sent)).toEqual(['/v1/me', '/v1/me', '/v1/sources', '/v1/me', '/v1/sources']);
  });

  it('sends nothing before a person is found, from the start', async () => {
    const { client, sent } = signIn((path) => (path === '/v1/me' ? found() : other()));
    const sources = client.getSources();
    await Promise.resolve();
    expect(paths(sent)).toEqual([]);
    await client.getMe();
    await sources;
    expect(paths(sent)).toEqual(['/v1/me', '/v1/sources']);
  });

  it.each([
    ['nobody is signed in', 'UNAUTHENTICATED'],
    ['the server refuses the connection', 'ACCESS_DENIED'],
  ] as const)('answers what it kept back with the refusal when %s', async (_name, code) => {
    const { status, message, retryable } = ERROR_TABLE[code];
    const { client, sent } = signIn((path) => (path === '/v1/me' ? new Response(JSON.stringify({ error: { code, message, retryable, traceId: 't' } }), { status }) : other()));
    const before = client.getSources();
    await client.getMe();
    expect(await before).toMatchObject({ ok: false, failure: { code } });
    await client.getAiStatus();
    expect(paths(sent)).toEqual(['/v1/me']);
  });

  it.each([
    ['a gateway error', () => new Response('', { status: 502 })],
    ['no answer at all', () => new Promise<Response>(() => {})],
    ['a failure of the server', () => new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: ERROR_TABLE.INTERNAL_ERROR.message, retryable: ERROR_TABLE.INTERNAL_ERROR.retryable, traceId: 't' } }), { status: 500 })],
  ])('releases nothing after %s, and everything once a later read finds a person', async (_name, failure) => {
    vi.useFakeTimers();
    try {
      let read = 0;
      const { client, sent } = signIn((path) => (path !== '/v1/me' ? other() : ++read === 1 ? failure() : found()));
      void client.getMe();
      void client.getSources();
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS * 2);
      expect(paths(sent)).toEqual(['/v1/me']);
      await client.getMe();
      await vi.advanceTimersByTimeAsync(0);
      expect(paths(sent)).toEqual(['/v1/me', '/v1/me', '/v1/sources']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a stopped request go at once, without sending it', async () => {
    const { client, sent } = signIn((path) => (path === '/v1/me' ? new Promise<Response>(() => {}) : other()));
    void client.getMe();
    const stop = new AbortController();
    const sources = client.getSources(stop.signal);
    stop.abort();
    expect(await sources).toEqual({ ok: false, failure: { code: 'ABORTED' } });
    expect(paths(sent)).toEqual(['/v1/me']);
  });

  it('goes by the newest answer of overlapping reads', async () => {
    const answers: Array<(response: Response) => void> = [];
    const { client, sent } = signIn((path) => (path === '/v1/me' ? new Promise<Response>((resolve) => void answers.push(resolve)) : other()));
    const older = client.getMe();
    const newer = client.getMe();
    answers[1]?.(refusal());
    await newer;
    answers[0]?.(found());
    await older;
    await client.getSources();
    expect(paths(sent)).toEqual(['/v1/me', '/v1/me']);
  });

  it('keeps nothing back once a person was found, whatever a later read says', async () => {
    const answers = [found(), refusal()];
    const { client, sent } = signIn((path) => (path === '/v1/me' ? (answers.shift() ?? refusal()) : other()));
    await client.getMe();
    await client.getMe();
    await client.getSources();
    expect(paths(sent)).toEqual(['/v1/me', '/v1/me', '/v1/sources']);
  });
});

describe('where the page does not say that people sign in', () => {
  it('sends every request as it is made, whatever /v1/me does', async () => {
    const { client, sent } = api((path) => (path === '/v1/me' ? new Promise<Response>(() => {}) : other()));
    void client.getMe();
    await client.getSources();
    expect(sent.map((request) => request.path)).toEqual(['/v1/me', '/v1/sources']);
  });
});
