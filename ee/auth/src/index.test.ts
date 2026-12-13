import { describe, expect, it } from 'vitest';
import { createIdentityExtension } from './index.js';

const configure = async (signIn: { publicOrigin: string; session?: unknown } | undefined) => {
  const extension = createIdentityExtension();
  const outcome = await extension.configure?.({}, {}, { sourceIds: [], ...(signIn === undefined ? {} : { signIn }) });
  return { extension, outcome };
};

describe('the sign-in extension', () => {
  it('adds no ordinary route and no AI or evidence member, and one sign-in route', () => {
    const extension = createIdentityExtension();

    expect(extension.routeGroups).toEqual([]);
    expect(extension.signInRoutes?.map((route) => [route.method, route.url, route.permission, route.withoutRole])).toEqual([['POST', '/v1/auth/logout', 'principal', true]]);
    for (const member of ['askClassifier', 'caseSummarizer', 'evidencePacks', 'aiAvailability', 'commands'] as const) expect(extension[member]).toBeUndefined();
  });

  it('names nobody for a request with no session cookie, so none is taken for the local person', async () => {
    const { extension } = await configure({ publicOrigin: 'https://nbx.example' });

    await expect(extension.principalResolver?.()?.resolve({ method: 'GET', cookie: 'sid=a', origin: undefined, clientAddress: '127.0.0.1' })).resolves.toBeUndefined();
  });

  it('has a daily task that removes dead sessions', () => {
    expect(createIdentityExtension().maintenanceTasks?.({ audit: { record: async () => {} }, logger: { warn: () => {} } }).map((task) => task.name)).toEqual(['delete-dead-sessions']);
  });

  it.each([
    ['no address', undefined, 'server.public_url'],
    ['a bad idle limit', { publicOrigin: 'https://nbx.example', session: { idle_minutes: 1 } }, 'auth.session.idle_minutes'],
  ])('does not configure with %s, and names the key', async (_, signIn, key) => {
    const { outcome } = await configure(signIn);

    expect(outcome).toEqual({ ok: false, problems: [expect.stringContaining(key)] });
  });
});
