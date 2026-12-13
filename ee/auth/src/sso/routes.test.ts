import { createHash } from 'node:crypto';
import { ANONYMOUS_ACTOR_ID, type AuditEvent, type SignInAnswer } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createPendingSignIns, type PendingSignIns } from './pending.js';
import { createOidcProvider, type OidcProvider } from './provider.js';
import { createSsoRoutes } from './routes.js';

const TRACE = 'trace-1';
const noRedemption = { redeem: async () => Promise.reject(new Error('no callback in these cases')) };

function routes({ provider, limit, origin = 'https://nbx.example' }: { readonly provider?: OidcProvider; readonly limit?: number; readonly origin?: string } = {}) {
  const events: AuditEvent[] = [];
  const asked: string[] = [];
  const logged: unknown[] = [];
  const kept: Parameters<PendingSignIns['add']>[] = [];
  const store = createPendingSignIns(limit === undefined ? {} : { limit });
  const pending: PendingSignIns = {
    ...store,
    add: async (...entry) => {
      const added = await store.add(...entry);
      if (added) kept.push(entry);
      return added;
    },
  };
  const [login] = createSsoRoutes({
    publicOrigin: origin,
    provider: provider ?? {
      ...noRedemption,
      authorizationUrl: async ({ redirectUri, state }) => {
        asked.push(redirectUri);
        return `https://id.example.test/auth?state=${state}`;
      },
    },
    pending,
    sessions: { issueFor: async () => undefined },
    newId: () => '0192f000-0000-7000-8000-000000000009',
    durableAudit: () => undefined,
    audit: () => ({ record: async (event) => void events.push(event) }),
    logger: () => ({ warn: (fields, message) => logged.push([fields, message]) }),
  });
  if (login === undefined) throw new Error('no login route');
  const start = (): Promise<SignInAnswer> => login.handler({ method: 'POST', headers: {}, traceId: TRACE, body: {} });
  return { start, events, asked, kept, logged };
}

describe('starting a sign-in', () => {
  it('answers the address to go to and binds the sign-in to this browser for ten minutes', async () => {
    const { start, events, asked } = routes();

    const answer = await start();

    expect(answer.body).toEqual({ outcome: 'redirect', authorizationUrl: expect.stringContaining('https://id.example.test/auth?state=') });
    expect(answer.cookies).toEqual([{ name: '__Host-nbx_oidc', value: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAgeSeconds: 600 }]);
    expect(asked).toEqual(['https://nbx.example/v1/auth/oidc/callback']);
    expect(events).toEqual([]);
  });

  it('keeps exactly what the address and the cookie were made from', async () => {
    const issuer = 'https://id.example.test';
    const provider = createOidcProvider({
      settings: { issuer, clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' },
      clientSecret: 'synthetic-secret',
      fetch: async () => Response.json({ issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` }),
    });
    const { start, kept } = routes({ provider });

    const answer = await start();

    const body = answer.body as { authorizationUrl: string };
    const sent = new URL(body.authorizationUrl).searchParams;
    const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');
    const [[state, signIn] = []] = kept;
    expect(kept).toHaveLength(1);
    expect(state).toBe(sent.get('state'));
    expect(signIn?.nonce).toBe(sent.get('nonce'));
    expect(sha256(signIn?.verifier ?? '')).toBe(sent.get('code_challenge'));
    expect(signIn?.bindingHash).toBe(sha256(answer.cookies?.[0]?.value ?? ''));
    expect(signIn?.returnPath).toBe('/');
  });

  it('uses a cookie without the host prefix over http on this machine', async () => {
    const answer = await routes({ origin: 'http://localhost:8080' }).start();

    expect(answer.cookies).toEqual([expect.objectContaining({ name: 'nbx_oidc', secure: false, sameSite: 'lax' })]);
  });

  it('makes a new binding for each start', async () => {
    const { start } = routes();

    const [first, second] = await Promise.all([start(), start()]);

    expect(first.cookies?.[0]?.value).not.toBe(second.cookies?.[0]?.value);
  });

  it('says busy, asks nothing of the provider and sets no cookie, when it holds as many as it may', async () => {
    const { start, events, asked, kept } = routes({ limit: 1 });
    await start();

    const answer = await start();

    expect(answer).toEqual({ body: { outcome: 'busy', traceId: TRACE } });
    expect(asked).toHaveLength(1);
    expect(kept).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it('keeps no more than it may when starts are made at once', async () => {
    const { start } = routes({ limit: 3 });

    const answers = await Promise.all(Array.from({ length: 8 }, () => start()));

    expect(answers.filter((answer) => answer.cookies !== undefined)).toHaveLength(3);
  });

  it('says why the provider gave no address, records it once and keeps nothing', async () => {
    const { start, events, kept, logged } = routes({
      limit: 1,
      provider: {
        ...noRedemption,
        authorizationUrl: async () => {
          throw Object.assign(new Error('synthetic-marker-secret'), { code: 'OIDC_ENDPOINT_REFUSED' });
        },
      },
    });

    const first = await start();
    const second = await start();

    expect(first).toEqual({ body: { outcome: 'failed', traceId: TRACE } });
    expect(second).toEqual(first);
    expect(events).toEqual(Array.from({ length: 2 }, () => ({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: 'auth.signin', result: 'failed', traceId: TRACE })));
    expect(kept).toEqual([]);
    expect(logged).toContainEqual([{ event: 'identity.provider_failed', outcome: 'failed', code: 'OIDC_ENDPOINT_REFUSED', traceId: TRACE }, expect.any(String)]);
    expect(JSON.stringify([events, logged])).not.toContain('synthetic-marker-secret');
  });
});
