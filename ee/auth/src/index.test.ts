import { describe, expect, it } from 'vitest';
import { createIdentityExtension } from './index.js';

describe('the sign-in extension', () => {
  it('adds no ordinary route and no AI or evidence member', () => {
    const extension = createIdentityExtension();
    expect(Object.keys(extension).sort()).toEqual(['name', 'principalResolver', 'routeGroups']);
    expect(extension.routeGroups).toEqual([]);
  });

  it('names nobody, so no request is taken for the local person', async () => {
    const resolver = createIdentityExtension().principalResolver?.();
    await expect(resolver?.resolve({ method: 'GET', cookie: 'sid=a', origin: undefined, clientAddress: '127.0.0.1' })).resolves.toBeUndefined();
  });
});
