import type { ProfileExtension } from '@neburyx/contracts';

/** The code of sign-in, loaded wherever `auth.mode` is set. There is no way to sign in yet, so it names nobody and every route that needs a person refuses. */
export function createIdentityExtension(): ProfileExtension {
  return {
    name: 'identity',
    routeGroups: [],
    principalResolver: () => ({ resolve: async () => undefined }),
  };
}
