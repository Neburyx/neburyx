import type { BrowserContext } from '@playwright/test';
import { withAccess } from './access.ts';

export async function signedInForOverview(context: BrowserContext, role: 'administrator' | 'viewer' = 'administrator', granted = true) {
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role };
    const capabilities = role === 'viewer' ? ['explore'] : ['explore', 'save', 'export'];
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal, capabilities, sources: granted ? withAccess(body.sources) : [], edition: 'enterprise', identityMode: 'user_based' }) });
  });
  await context.route((url) => url.pathname === '/v1/auth/sign-in', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true }) }));
}
