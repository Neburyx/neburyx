import type { AdminAuditEvent, AdminAuditResponse, SourceSummary } from '@neburyx/contracts';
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

const auditEvent = (number: number, over: Partial<AdminAuditEvent>): AdminAuditEvent => ({
  id: `0198c0de-0000-7000-8000-${String(number).padStart(12, '0')}`,
  at: `2026-03-02T10:${String(60 - number).padStart(2, '0')}:16.000000Z`,
  actor: { id: '0198c0de-0000-7000-8000-00000000000a', name: 'Avery Quinn' },
  role: 'investigator',
  action: 'entity.search',
  result: 'success',
  caseRef: `CASE-SYNTHETIC-${number}`,
  source: { id: 'banking-demo', name: 'banking-demo' },
  resource: { type: 'search', ref: null },
  details: [],
  detailsUnavailable: false,
  ...over,
});

const AUDIT_EVENTS: AdminAuditEvent[] = [
  auditEvent(1, { action: 'ai.case-summary.closed', result: 'partial', resource: { type: 'view', ref: 'saved' }, details: [{ field: 'model', value: 'synthetic-model' }, { field: 'promptVersion', value: '4' }, { field: 'tokensIn', value: 1800 }, { field: 'sentencesKept', value: 6 }, { field: 'sentencesRemoved', value: 1 }] }),
  auditEvent(2, { action: 'sensitive.access' }),
  auditEvent(3, { action: 'export.create', role: 'administrator' }),
  auditEvent(4, { action: 'graph.expand', result: 'denied', role: 'viewer' }),
  auditEvent(5, { action: 'assistant.turn.closed', details: [{ field: 'route', value: 'view' }] }),
  auditEvent(6, { action: 'auth.signin', role: null, caseRef: null, source: null, resource: null }),
];

/** An audit log of synthetic events, on two pages. */
export async function signedInForAudit(context: BrowserContext) {
  await signedInForOverview(context);
  await context.route((url) => url.pathname === '/v1/admin/audit', async (route) => {
    const asked = new URL(route.request().url()).searchParams;
    const body: AdminAuditResponse = {
      from: asked.get('from') ?? '2026-03-02',
      to: asked.get('to') ?? '2026-03-02',
      items: asked.get('result') === 'refused' ? [] : AUDIT_EVENTS,
      nextCursor: asked.has('cursor') ? null : 'continuation',
      choices: { actors: { items: [{ id: '0198c0de-0000-7000-8000-00000000000a', name: 'Avery Quinn' }], complete: true }, actions: { items: [...new Set(AUDIT_EVENTS.map((event) => event.action))].sort(), complete: true } },
    };
    return route.fulfill({ json: body });
  });
}
