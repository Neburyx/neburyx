import type { SourceSummary } from '@neburyx/contracts';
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

/** Exercise two admin list pages with just the four allowed fields of the existing source fixtures. */
export async function signedInForAdminSources(context: BrowserContext) {
  await signedInForOverview(context);
  await context.route((url) => url.pathname === '/v1/admin/sources', async (route) => {
    const ordinary = await route.fetch({ url: new URL('/v1/sources', route.request().url()).toString() });
    const { items } = await ordinary.json();
    const rows = items.map(({ id, alias, state, synthetic, lastTest }: SourceSummary) => ({ id, alias, state, synthetic, users: 2, limits: { maxPage: 50, defaultPage: 25, maxHops: 4, timeoutMs: 5000, pathResultsCap: 25, userConcurrency: 2, sourceConcurrency: 32, queueWaitMs: 2000, breakerFailures: 5, breakerWindowMs: 60000, breakerCooldownMs: 30000, requestsPerMinute: 120, heavyOpThreshold: 500, maxValueBytes: 1024, rankedReadMaxNeighbors: 100000 }, mappingSummary: { entityTypes: 4, relationshipTypes: 2, derivedRules: 0 }, identity: 'service-principal', secretReference: 'DEMO_PASSWORD', lastCheck: lastTest == null ? null : { at: lastTest.checkedAt, outcome: lastTest.outcome, version: null, verification: 'unknown' }, connection: { host: 'demo.example.test', port: 7687, tls: 'required' } }));
    const after = new URL(route.request().url()).searchParams.get('cursor') === 'continuation';
    return route.fulfill({ json: { items: rows, nextCursor: after ? null : 'continuation' } });
  });
}
