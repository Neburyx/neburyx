import { ERROR_TABLE, type AdminAiDataResponse, type AdminAuditEvent, type AdminAuditResponse, type AdminSettingsResponse, type SourceSummary } from '@neburyx/contracts';
import type { BrowserContext } from '@playwright/test';
import { withAccess } from './access.ts';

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

export async function signedInForOverview(context: BrowserContext, role: 'administrator' | 'viewer' = 'administrator', granted = true) {
  await context.route((url) => url.pathname === '/v1/me', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { sources: object[] };
    const principal = { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Avery Quinn', role };
    const capabilities = role === 'viewer' ? ['explore'] : ['explore', 'save', 'export'];
    return route.fulfill({ headers: { 'content-type': 'application/json', 'x-neburyx-proof': 'proof-1' }, body: JSON.stringify({ ...body, principal, capabilities, sources: granted ? withAccess(body.sources) : [], edition: 'enterprise', identityMode: 'user_based' }) });
  });
  await context.route((url) => url.pathname === '/v1/admin/overview', (route) => route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { users: { total: 14, active: 12 }, readsToday: 1284, denied: { count: 6, last: { role: 'viewer', action: 'export.create', at: '2026-03-02T09:12:00.000000Z' } }, recentChanges: [auditEvent(1, { action: 'user.disable', actor: { id: '0198c0de-0000-7000-8000-00000000000a', name: 'Avery Quinn' }, source: null, resource: { type: 'user', ref: 'u1', name: 'Jordan Pike' } })], emergencySignIns: { newest: { at: '2026-03-02T07:02:00.000000Z', clientAddress: '192.0.2.7' }, months: ['2026-03', '2025-11'] } } }));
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

/** The synthetic audit log with its export: a ready file the download gives, or a selection too large for one. */
export async function signedInForAuditExport(context: BrowserContext, outcome: 'ready' | 'too-large') {
  await signedInForAudit(context);
  await context.route((url) => url.pathname === '/v1/admin/audit/exports', (route) =>
    outcome === 'ready'
      ? route.fulfill({ status: 201, json: { id: '0198c0de-0000-7000-8000-0000000000e1', status: 'ready', format: 'csv', filename: 'neburyx-audit-20260302T101736Z.csv', sizeBytes: 4, createdAt: '2026-03-02T10:17:36Z', expiresAt: '2026-03-09T10:17:36Z' } })
      : route.fulfill({ status: 400, json: { error: { code: 'INVALID_REQUEST', message: 'More events match than one export holds. Choose a shorter range, or a user, action or status, then export again.', retryable: false, traceId: 'trace', details: { reason: 'export-too-large', maxEvents: 10_000 } } } }),
  );
  await context.route((url) => url.pathname === '/v1/exports/0198c0de-0000-7000-8000-0000000000e1/download', (route) =>
    route.fulfill({ headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="neburyx-audit-20260302T101736Z.csv"' }, body: 'rows' }),
  );
}

/** The grants of whichever account is opened, as a Viewer's with a source of a long name, kept in memory so that a save is read back. */
async function grantsOfAccounts(context: BrowserContext) {
  let version = 1;
  const held = new Set(['source-0', 'source-1']);
  await context.route((url) => /^\/v1\/admin\/users\/[^/]+\/grants$/.test(url.pathname), (route) => {
    const userId = new URL(route.request().url()).pathname.split('/')[4] ?? '';
    if (route.request().method() === 'PUT') {
      const { changes } = route.request().postDataJSON() as { changes: { sourceId: string; held: boolean }[] };
      for (const change of changes) {
        if (change.held) held.add(change.sourceId);
        else held.delete(change.sourceId);
      }
      version += changes.length;
      return route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { version } });
    }
    const sources = Array.from({ length: 3 }, (_, at) => ({ sourceId: `source-${at}`, name: `risk-investigations-sandbox-${at}`, held: held.has(`source-${at}`), sensitive: false }));
    return route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { userId, role: 'viewer', disabled: false, version, sources, keptElsewhere: true, preview: { email: 'j•••@•••', phone: '+1 ••••••42' } } });
  });
}

/** Two pages of accounts with long names and many sources, so that the page is tried at its widest. */
export async function signedInForAdminUsers(context: BrowserContext) {
  await signedInForOverview(context);
  await grantsOfAccounts(context);
  const source = (index: number) => ({ sourceId: `source-${index}`, name: `risk-investigations-sandbox-${index}`, viewSensitive: index === 0 });
  const account = (index: number, over: object = {}) => ({ id: `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`, name: 'Maximiliana Featherstonehaugh-Vanterpool of the Regional Investigations Unit', email: 'maximiliana.featherstonehaugh-vanterpool@investigations.example.test', role: 'investigator', status: 'active', lastActiveAt: '2026-10-30T10:18:00.000Z', signInName: 'maximiliana.featherstonehaugh', locked: false, breakGlass: false, version: 1, sources: Array.from({ length: 6 }, (_, at) => source(at)), ...over });
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => {
    const after = new URL(route.request().url()).searchParams.get('cursor') === 'continuation';
    const items = after ? [account(3, { name: 'Jordan Pike', email: null, role: null, status: 'disabled', lastActiveAt: null, signInName: 'jordan.pike', sources: [] })] : [account(1), account(2, { name: 'Taylor Reed', email: 'taylor.reed@example.test', role: 'viewer', locked: true, signInName: 'taylor.reed' })];
    return route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { mode: 'user_based', items, total: { value: 3, quality: 'exact', scope: 'users' }, nextCursor: after ? null : 'continuation' } });
  });
}

export async function signedInForQueryBudgets(context: BrowserContext) {
  await signedInForOverview(context);
  // a save is held until the page it was made on is closed: the values it stored are what every later read answers
  const stored: Record<string, number> = {};
  const writes: unknown[] = [];
  let version = 3;
  await context.route((url) => url.pathname === '/v1/admin/policies/limits', (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { sourceId: string; limits: Record<string, number>; expectedVersion: number };
      writes.push(body);
      if (body.expectedVersion !== version) return route.fulfill({ status: ERROR_TABLE.CONFLICT.status, json: { error: { code: 'CONFLICT', message: ERROR_TABLE.CONFLICT.message, retryable: ERROR_TABLE.CONFLICT.retryable, traceId: 'tr-ux' } } });
      Object.assign(stored, body.limits);
      return route.fulfill({ json: { sourceId: body.sourceId, version: (version += 1) } });
    }
    const limit = (key: string, value: number, productCeiling: number | null, mappingCeiling: number | null = null) => ({ key, value: stored[key] ?? value, origin: key in stored ? 'saved' : mappingCeiling === null ? 'default' : 'mapping', productCeiling, mappingCeiling });
    const limits = [limit('maxPage', 50, 50), limit('maxHops', 3, 4, 3), limit('timeoutMs', 8000, 10_000, 8000), limit('pathResultsCap', 5, 25), limit('userConcurrency', 2, 8), limit('sourceConcurrency', 32, 256), limit('queueWaitMs', 2000, 5000), limit('heavyOpThreshold', 500, 500)];
    const url = new URL(route.request().url());
    const saved = (version: number, from: number | null, to: number) => ({ version, updatedBy: 'Synthetic Person', updatedAt: `2026-01-0${version}T10:24:00.000Z`, changes: [{ key: 'timeoutMs', from, to }] });
    const history = url.searchParams.has('cursor') ? { items: [saved(1, null, 6000)], nextCursor: null } : { items: [saved(3, 5000, 8000), saved(2, 6000, 5000)], nextCursor: 'older' };
    return route.fulfill({ json: { sourceId: url.searchParams.get('sourceId'), version, limits, history } });
  });
  return { writes };
}

/** The AI and privacy page with a switch that can be changed, a pinned one and one change in the history. */
export async function signedInForAiPrivacy(context: BrowserContext) {
  await signedInForOverview(context);
  const settings: AdminSettingsResponse = {
    items: [
      { key: 'features.ask', on: true, available: true, changeable: true, reason: null, origin: 'default', saved: null, version: 1 },
      { key: 'features.summary', on: false, available: false, changeable: true, reason: 'console', origin: 'console', saved: false, version: 2 },
      { key: 'features.assistant', on: false, available: false, changeable: false, reason: 'deployment', origin: 'deployment', saved: null, version: 1 },
    ],
    retention: { days: 365, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, asOf: '2026-12-30T10:00:00.000Z' },
    exportRetention: { days: 7, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true },
    deletedRetention: { days: 30, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true },
    threadRetention: { rule: 'clear', origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true },
    changes: [{ key: 'features.summary', version: 2, from: true, to: false, by: 'Avery Quinn', at: '2026-12-30T14:02:00.000Z' }],
  };
  const aiData: AdminAiDataResponse = {
    policy: {
      provider: { name: 'anthropic', host: 'api.anthropic.com' },
      features: [
        { feature: 'ask', state: 'configured', model: 'claude-haiku-5-5' },
        { feature: 'summary', state: 'configured', model: 'claude-sonnet-5-5' },
        { feature: 'assistant', state: 'deployment', model: null },
      ],
      tracing: null,
      assistantContext: null,
      keptDays: { summary: null, assistant: null },
      examples: [],
    },
  };
  await context.route((url) => url.pathname === '/v1/admin/settings', (route) => route.fulfill({ json: settings }));
  await context.route((url) => url.pathname === '/v1/admin/ai-data', (route) => route.fulfill({ json: aiData }));
}

/** The accounts and four invites, open, expired and used; a created invite gives a link and a revoked one leaves the list. */
export async function signedInForInvites(context: BrowserContext) {
  await signedInForAdminUsers(context);
  const id = (number: number) => `0192f000-0000-7000-8000-0000000009${String(number).padStart(2, '0')}`;
  const invite = (number: number, over: object) => ({ id: id(number), email: null, signInName: 'leah.novak', role: 'investigator', issuer: { kind: 'person', name: 'Avery Quinn' }, expiresAt: '2026-03-03T10:30:00.000Z', expired: false, usedAt: null, ...over });
  let items = [
    invite(1, { email: 'leah.novak@example.test' }),
    invite(2, { email: 'maximiliana.featherstonehaugh-vanterpool@investigations.example.test', role: 'viewer', issuer: { kind: 'host' } }),
    invite(4, { email: 'sam.okafor@example.test', signInName: 'sam.okafor', expiresAt: '2026-02-27T09:00:00.000Z', expired: true }),
    invite(3, { email: 'dana.cho@example.test', expiresAt: '2026-03-01T11:12:00.000Z', expired: true, usedAt: '2026-02-28T11:12:00.000Z' }),
  ];
  const account = (number: number, name: string, role: string) => ({ id: `0192f000-0000-7000-8000-${String(number).padStart(12, '0')}`, name, email: `${name.toLowerCase().replace(' ', '.')}@example.test`, role, status: 'active', lastActiveAt: '2026-03-01T10:18:00.000Z', signInName: name.toLowerCase().replace(' ', '.'), locked: false, breakGlass: false, version: 1, sources: [{ sourceId: 'demo', name: 'demo', viewSensitive: false }] });
  const accounts = [account(1, 'Avery Quinn', 'administrator'), account(2, 'Taylor Reed', 'investigator'), account(3, 'Jordan Pike', 'viewer')];
  await context.route((url) => url.pathname === '/v1/admin/users', (route) => {
    if (route.request().method() !== 'POST') return route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { mode: 'user_based', items: accounts, total: { value: 3, quality: 'exact', scope: 'users' }, openInvites: 2, nextCursor: null } });
    const { email, signInName } = route.request().postDataJSON() as { email: string; signInName: string };
    items = [invite(9, { email, signInName }), ...items];
    return route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { id: id(9), link: 'https://neburyx.example.test/invite#t=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG', expiresAt: '2026-03-03T10:30:00.000Z' } });
  });
  await context.route((url) => url.pathname === '/v1/admin/invites', (route) => route.fulfill({ headers: { 'x-neburyx-proof': 'proof-1' }, json: { items, open: { value: items.filter((row) => !row.expired && row.usedAt === null).length, quality: 'exact', scope: 'invites' }, olderNotShown: true, nextCursor: null } }));
  await context.route((url) => url.pathname.startsWith('/v1/admin/invites/'), (route) => {
    items = items.filter((row) => !route.request().url().endsWith(row.id));
    return route.fulfill({ status: 204, headers: { 'x-neburyx-proof': 'proof-1' } });
  });
}
