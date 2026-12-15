import { ACCESS_DENIED_ENTRIES, ACCESS_DENIED_REASONS, ERROR_TABLE } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createApiClient, type Fetcher } from './client.js';
import type { SessionLoss } from './session-guard.js';

const ADA = '0198c0de-0000-7000-8000-00000000000a';
const BO = '0198c0de-0000-7000-8000-00000000000b';
const PROOF_HEADER = 'x-neburyx-proof';

const me = (id: string, identityMode = 'user_based') => ({ principal: { id, displayName: 'Ada', role: 'investigator' }, capabilities: ['explore'], edition: 'enterprise', identityMode, sources: [] });
const refusal = (status: number, code: 'UNAUTHENTICATED' | 'ACCESS_DENIED' | 'INTERNAL_ERROR', more: object = {}) => new Response(JSON.stringify({ error: { code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't', ...more } }), { status });
const reason = ACCESS_DENIED_REASONS[0];
const changed = () => refusal(403, 'ACCESS_DENIED', { message: ACCESS_DENIED_ENTRIES[reason].message, retryable: ACCESS_DENIED_ENTRIES[reason].retryable, details: { reason } });
const unauthenticated = () => refusal(401, 'UNAUTHENTICATED');
const denied = () => refusal(403, 'ACCESS_DENIED');
const sources = () => new Response(JSON.stringify({ items: [], nextCursor: null }));

/** What `/v1/me` answers next: a person with a proof, nobody (`401`) or a failure that says nothing. */
type MeAnswer = { readonly id: string; readonly proof: string; readonly mode?: string } | 'nobody' | 'broken';

function session(mes: readonly MeAnswer[], answers: ReadonlyArray<() => Response>, logout: () => Response | Promise<Response> = () => new Response(null, { status: 204 })) {
  const sent: Array<{ readonly path: string; readonly proof: string | undefined }> = [];
  let meAt = 0;
  let at = 0;
  const transport: Fetcher = async (path, init) => {
    sent.push({ path, proof: init?.headers?.[PROOF_HEADER] });
    if (path === '/v1/me') {
      const answer = mes[Math.min(meAt++, mes.length - 1)];
      if (answer === 'nobody') return unauthenticated();
      if (answer === 'broken' || answer === undefined) return new Response('', { status: 502 });
      return new Response(JSON.stringify(me(answer.id, answer.mode)), { headers: { [PROOF_HEADER]: answer.proof } });
    }
    if (path === '/v1/auth/logout') return logout();
    return (answers[Math.min(at++, answers.length - 1)] as () => Response)();
  };
  const client = createApiClient(transport);
  const losses: SessionLoss[] = [];
  client.sessionLost((loss) => losses.push(loss));
  const paths = () => sent.slice(1).map((request) => request.path);
  return { client, sent, losses, paths, logouts: () => sent.filter((request) => request.path === '/v1/auth/logout') };
}

async function signedIn(mes: readonly MeAnswer[], answers: ReadonlyArray<() => Response>, logout?: () => Response | Promise<Response>) {
  const made = session([{ id: ADA, proof: 'p1' }, ...mes], answers, logout);
  await made.client.getMe();
  return made;
}

describe('an answer that may mean the session is gone', () => {
  it('asks who is there before anything else, and loses the session when nobody is', async () => {
    const { client, losses, paths } = await signedIn(['nobody'], [unauthenticated]);

    const result = await client.getSources();

    expect(result.ok).toBe(false);
    expect(paths()).toEqual(['/v1/sources', '/v1/me']);
    expect(losses).toEqual(['ended']);
  });

  it('says the session is another person’s when it is', async () => {
    const { client, losses, paths } = await signedIn([{ id: BO, proof: 'p9' }], [unauthenticated]);

    await client.getSources();

    expect(paths()).toEqual(['/v1/sources', '/v1/me']);
    expect(losses).toEqual(['replaced']);
  });

  it.each([
    ['a 401', unauthenticated],
    ['a refused proof', denied],
  ])('sends the request once more with the new proof after %s for the same person', async (_name, answer) => {
    const { client, sent, losses, logouts } = await signedIn([{ id: ADA, proof: 'p2' }], [answer, sources]);

    const result = await client.getSources();

    expect(result.ok).toBe(true);
    expect(sent.slice(1).map((request) => [request.path, request.proof])).toEqual([
      ['/v1/sources', 'p1'],
      ['/v1/me', 'p1'],
      ['/v1/sources', 'p2'],
    ]);
    expect(losses).toEqual([]);
    expect(logouts()).toEqual([]);
  });

  it('takes a second 401 on the resend for nobody', async () => {
    const { client, losses, paths } = await signedIn([{ id: ADA, proof: 'p2' }], [unauthenticated]);

    await client.getSources();

    expect(paths()).toEqual(['/v1/sources', '/v1/me', '/v1/sources']);
    expect(losses).toEqual(['ended']);
  });

  it('shows a refusal with an unchanged proof as the refusal of a role', async () => {
    const { client, losses, paths } = await signedIn([{ id: ADA, proof: 'p1' }], [denied]);

    const result = await client.getSources();

    expect(result).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(paths()).toEqual(['/v1/sources', '/v1/me']);
    expect(losses).toEqual([]);
  });

  it('shows the refusal of a role that the resend meets', async () => {
    const { client, losses, logouts } = await signedIn([{ id: ADA, proof: 'p2' }], [denied]);

    const result = await client.getSources();

    expect(result).toMatchObject({ ok: false, failure: { code: 'ACCESS_DENIED' } });
    expect(losses).toEqual([]);
    expect(logouts()).toEqual([]);
  });

  it.each([
    ['succeeds', () => new Response(null, { status: 204 })],
    ['fails', () => new Response('', { status: 500 })],
  ])('tries no third time when the proof is refused again, and ends the session once with the latest proof when the sign-out %s', async (_name, logout) => {
    const { client, losses, paths, logouts } = await signedIn(
      [
        { id: ADA, proof: 'p2' },
        { id: ADA, proof: 'p3' },
      ],
      [denied],
      logout,
    );

    await client.getSources();

    expect(paths()).toEqual(['/v1/sources', '/v1/me', '/v1/sources', '/v1/me', '/v1/auth/logout']);
    expect(logouts().map((request) => request.proof)).toEqual(['p3']);
    expect(losses).toEqual(['abandoned']);
  });

  it('resends, drops and ends nothing when /v1/me cannot be read', async () => {
    const { client, losses, paths } = await signedIn(['broken'], [unauthenticated]);

    const result = await client.getSources();

    expect(result).toMatchObject({ ok: false, failure: { code: 'UNAUTHENTICATED' } });
    expect(paths()).toEqual(['/v1/sources', '/v1/me']);
    expect(losses).toEqual([]);
  });

  it('reads /v1/me once and reports one loss when several requests are turned away at once', async () => {
    const { client, losses, paths } = await signedIn(['nobody'], [unauthenticated]);

    await Promise.all([client.getSources(), client.getSources(), client.getAiStatus()]);

    expect(paths().filter((path) => path === '/v1/me')).toHaveLength(1);
    expect(losses).toEqual(['ended']);
  });

  it('tells a listener that comes after the loss', async () => {
    const { client } = await signedIn(['nobody'], [unauthenticated]);
    await client.getSources();
    const later: SessionLoss[] = [];

    client.sessionLost((loss) => later.push(loss));

    expect(later).toEqual(['ended']);
  });

  it.each([
    ['a refusal that gives a reason', changed],
    ['another error', () => refusal(500, 'INTERNAL_ERROR')],
  ])('leaves %s alone', async (_name, answer) => {
    const { client, losses, paths } = await signedIn(['nobody'], [answer]);

    await client.getSources();

    expect(paths()).toEqual(['/v1/sources']);
    expect(losses).toEqual([]);
  });

  it('asks nothing where nobody signs in', async () => {
    const { client, paths, losses } = session([{ id: ADA, proof: 'p1', mode: 'none' }], [unauthenticated]);
    await client.getMe();

    await client.getSources();

    expect(paths()).toEqual(['/v1/sources']);
    expect(losses).toEqual([]);
  });
});

describe('every way a request is made', () => {
  it.each([
    ['a download', (client: ReturnType<typeof createApiClient>) => client.downloadExport('e')],
    ['a streamed turn', (client: ReturnType<typeof createApiClient>) => client.assistantTurn({ investigationId: 'i', message: 'm' } as never, undefined, () => undefined)],
    ['a call of the agent', (client: ReturnType<typeof createApiClient>) => client.getAgentPlan()],
    ['a change', (client: ReturnType<typeof createApiClient>) => client.copyPattern('p')],
  ])('goes through the same checks: %s', async (_name, call) => {
    const { client, losses } = await signedIn(['nobody'], [unauthenticated]);

    await call(client);

    expect(losses).toEqual(['ended']);
  });
});

describe('a proof that is refused twice', () => {
  const twice = [
    { id: ADA, proof: 'p2' },
    { id: ADA, proof: 'p3' },
  ];

  it('signs out once, with the latest proof, when several requests meet it at once', async () => {
    const { client, losses, logouts } = await signedIn(twice, [denied]);

    await Promise.all([client.getSources(), client.getSources(), client.getSources()]);

    expect(logouts().map((request) => request.proof)).toEqual(['p3']);
    expect(losses).toEqual(['abandoned']);
  });

  it('reports the loss though the sign-out is never answered', async () => {
    const { client, losses } = await signedIn(twice, [denied], () => new Promise<Response>(() => undefined));

    await client.getSources();

    expect(losses).toEqual(['abandoned']);
  });
});

describe('a sign-out the person asked for', () => {
  it('is no loss of the session, nor is what other requests are answered once it has ended it', async () => {
    const { client, losses } = await signedIn(['nobody'], [unauthenticated]);

    expect(await client.signOut()).toBe('ended');
    await client.getSources();

    expect(losses).toEqual([]);
  });

  it('leaves a later loss to be reported when it did not end the session', async () => {
    const { client, losses } = await signedIn(['nobody'], [unauthenticated], () => new Response('', { status: 502 }));

    expect(await client.signOut()).toBe('failed');
    await client.getSources();

    expect(losses).toEqual(['ended']);
  });
});
