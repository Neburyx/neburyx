import { describe, expect, it } from 'vitest';
import { createIdentityExtension } from './index.js';
import { NO_CLIENT_SECRET_PROBLEM } from './settings.js';

const KEY = Buffer.alloc(32, 7).toString('base64');
const SSO = { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };
const SECRET = { OIDC_CLIENT_SECRET: 'synthetic-client-secret' };

const configure = async (given: { publicOrigin: string; session?: unknown; mode?: 'sso' | 'user_based'; totpKeyEnv?: string } | undefined, env: Record<string, string> = {}) => {
  const extension = createIdentityExtension();
  const signIn = given === undefined ? undefined : given.mode === 'user_based' ? { ...given, mode: 'user_based' as const } : { ...given, mode: 'sso' as const, sso: SSO };
  const outcome = await extension.configure?.({}, { ...SECRET, ...env }, { sourceIds: [], ...(signIn === undefined ? {} : { signIn }) });
  return { extension, outcome };
};

describe('the sign-in extension', () => {
  it('adds no ordinary route and no AI or evidence member, its sign-in routes and the host commands', () => {
    const extension = createIdentityExtension();

    expect(extension.routeGroups).toEqual([]);
    expect(extension.signInRoutes?.map((route) => [route.method, route.url, route.permission, route.withoutRole])).toEqual([['POST', '/v1/auth/logout', 'principal', true], ['POST', '/v1/auth/local/links/redeem', 'public', undefined], ['POST', '/v1/auth/local/login', 'public', undefined], ['POST', '/v1/auth/local/mfa', 'public', undefined], ['POST', '/v1/me/password', 'principal', undefined], ['POST', '/v1/auth/links/verify', 'principal', undefined]]);
    for (const member of ['askClassifier', 'caseSummarizer', 'evidencePacks', 'aiAvailability'] as const) expect(extension[member]).toBeUndefined();
    expect(extension.commands?.map((command) => [command.name, command.needsDeployment])).toEqual([['admin', true], ['link', true]]);
  });

  it('names nobody for a request with no session cookie, so none is taken for the local person', async () => {
    const { extension } = await configure({ publicOrigin: 'https://nbx.example' });

    await expect(extension.principalResolver?.()?.resolve({ method: 'GET', cookie: 'sid=a', origin: undefined, clientAddress: '127.0.0.1' })).resolves.toBeUndefined();
  });

  it('does not configure with the sso mode and its secret unset', async () => {
    const sso = { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };

    const outcome = await createIdentityExtension().configure?.({}, {}, { sourceIds: [], signIn: { mode: 'sso', sso, publicOrigin: 'https://nbx.example' } });

    expect(outcome).toEqual({ ok: false, problems: [NO_CLIENT_SECRET_PROBLEM] });
  });

  it('has a daily task that removes dead sessions', () => {
    expect(createIdentityExtension().maintenanceTasks?.({ audit: { record: async () => {} }, logger: { warn: () => {} }, auditRetention: async () => ({ days: 365, origin: 'default' }) }).map((task) => task.name)).toEqual(['delete-dead-sessions']);
  });

  it.each([
    ['no address', undefined, 'server.public_url'],
    ['a bad idle limit', { publicOrigin: 'https://nbx.example', session: { idle_minutes: 1 } }, 'auth.session.idle_minutes'],
  ])('does not configure with %s, and names the key', async (_, signIn, key) => {
    const { outcome } = await configure(signIn);

    expect(outcome).toEqual({ ok: false, problems: [expect.stringContaining(key)] });
  });

  const userBased = { publicOrigin: 'https://nbx.example', mode: 'user_based', totpKeyEnv: 'AUTHENTICATOR_KEY' } as const;

  it.each([
    ['no setting', { publicOrigin: 'https://nbx.example', mode: 'user_based' } as const, {}],
    ['the variable unset', userBased, {}],
    ['a key of 31 bytes', userBased, { AUTHENTICATOR_KEY: Buffer.alloc(31, 7).toString('base64') }],
    ['a value that is not base64', userBased, { AUTHENTICATOR_KEY: 'a-secret-that-is-no-key' }],
  ])('does not configure user-based sign-in with %s, and names the setting and no value', async (_, signIn, env) => {
    const { outcome } = await configure(signIn, env);

    expect(outcome).toEqual({ ok: false, problems: [expect.stringContaining('auth.totp_key_env')] });
    for (const value of Object.values(env)) expect(JSON.stringify(outcome)).not.toContain(value);
  });

  it('configures user-based sign-in with a key of 32 bytes, and single sign-on with none', async () => {
    expect((await configure(userBased, { AUTHENTICATOR_KEY: KEY })).outcome).toEqual({ ok: true });
    expect((await configure({ publicOrigin: 'https://nbx.example', mode: 'sso' })).outcome).toMatchObject({ ok: true });
  });
});
