/**
 * The route rows of the rule table, split by who calls them for their events: each row is in one group. A group names
 * the test file that holds its calls, or is pending while it has none.
 */
export interface RouteGroup {
  readonly calls: string | 'pending';
  readonly rows: readonly string[];
}

const AGENT_RUN = '/v1/agent/investigations/:id/runs/:runId';

export const ROUTE_GROUPS = {
  account: {
    calls: 'account-routes.integration.test.ts',
    rows: [
      'GET /healthz',
      'GET /readyz',
      'GET /v1/auth/sign-in',
      'POST /v1/auth/local/login',
      'POST /v1/auth/local/mfa',
      'POST /v1/auth/local/links/redeem',
      'POST /v1/auth/links/verify',
      'POST /v1/auth/oidc/login',
      'GET /v1/auth/oidc/callback',
      'GET /v1/auth/oidc/logout',
      'POST /v1/auth/logout',
      'GET /v1/me',
      'POST /v1/me/password',
      'GET /v1/me/preferences',
      'PUT /v1/me/preferences',
      'GET /v1/ai/status',
      'GET /v1/admin/ai-data',
      'GET /v1/admin/settings',
      'GET /v1/evidence-packs/status',
    ],
  },
  'source reads': {
    calls: 'source-routes.integration.test.ts',
    rows: [
      'GET /v1/admin/audit',
      'POST /v1/admin/audit/exports',
      'GET /v1/admin/sources',
      'GET /v1/admin/overview',
      'GET /v1/admin/users',
      'GET /v1/admin/invites',
      'GET /v1/admin/policies/limits',
      'GET /v1/admin/users/:id/grants',
      'PUT /v1/admin/users/:id/grants',
      'POST /v1/admin/users',
      'GET /v1/sources',
      'GET /v1/sources/:id/profile',
      'POST /v1/sources/:id/test',
      'GET /v1/templates',
      'POST /v1/templates/:id/run',
      'GET /v1/watchlists',
      'GET /v1/entities/:sourceId/:entityType/:stableId',
      'POST /v1/entities/lookup',
      'GET /v1/edges/:ref',
      'GET /v1/source-links/:ref',
      'POST /v1/search/entities',
      'POST /v1/search/entities/more',
      'POST /v1/graph/expand',
      'POST /v1/graph/preview-expansion',
      'POST /v1/graph/derived-neighbors',
      'POST /v1/graph/coverage',
      'POST /v1/graph/paths',
      'POST /v1/graph/read-refs',
      'GET /v1/lookup/destinations',
      'POST /v1/lookup/prepare',
      'POST /v1/lookup/send',
      'POST /v1/lookup/deny',
      'POST /v1/patterns/validate',
      'POST /v1/patterns/preview',
      'POST /v1/patterns/run',
      'POST /v1/patterns/:id/run',
    ],
  },
  'saved work': {
    calls: 'saved-work-routes.integration.test.ts',
    rows: [
      'POST /v1/investigations',
      'GET /v1/investigations',
      'GET /v1/investigations/:id',
      'GET /v1/investigations/:id/oversight',
      'PUT /v1/investigations/:id',
      'DELETE /v1/investigations/:id',
      'POST /v1/investigations/:id/status',
      'POST /v1/investigations/:id/restore',
      'PUT /v1/investigations/:id/draft',
      'GET /v1/views',
      'GET /v1/investigations/:id/views',
      'POST /v1/investigations/:id/views',
      'PUT /v1/investigations/:id/views/:viewId',
      'POST /v1/investigations/:id/views/:viewId/delete',
      'POST /v1/investigations/:id/views/:viewId/restore',
      'GET /v1/patterns',
      'POST /v1/patterns',
      'PUT /v1/patterns/:id',
      'DELETE /v1/patterns/:id',
      'POST /v1/patterns/:id/copy',
      'POST /v1/investigations/:id/exports',
      'GET /v1/exports/:id',
      'GET /v1/exports/:id/download',
    ],
  },
  ai: {
    calls: 'ai-routes.integration.test.ts',
    rows: [
      'POST /v1/ask',
      'POST /v1/ask/continue',
      'POST /v1/summary',
      'POST /v1/assistant/turns',
      'PUT /v1/admin/settings/:key',
      'POST /v1/admin/ai-data/connection-test',
      'PUT /v1/admin/policies/limits',
      'GET /v1/assistant/investigations/:id/thread',
      'GET /v1/assistant/threads',
      'POST /v1/assistant/threads/lookup',
      'POST /v1/assistant/investigations/:id/thread/clear',
      'GET /v1/investigations/:id/screenings/:screeningId',
      'GET /v1/investigations/:id/draft/ai-notes',
      'POST /v1/investigations/:id/draft/ai-notes',
      'GET /v1/agent/plan',
      'POST /v1/agent/investigations/:id/runs',
      `GET ${AGENT_RUN}`,
      `GET ${AGENT_RUN}/result`,
      `GET ${AGENT_RUN}/checked-list`,
      `POST ${AGENT_RUN}/cancel`,
      `GET ${AGENT_RUN}/continuation`,
      `POST ${AGENT_RUN}/continuation`,
      'POST /v1/investigations/:id/checked-lists',
      'GET /v1/investigations/:id/checked-list',
    ],
  },
  evidence: {
    calls: 'evidence-routes.integration.test.ts',
    rows: ['GET /v1/evidence-packs', 'GET /v1/investigations/:id/evidence-packs', 'POST /v1/investigations/:id/evidence-packs', 'GET /v1/evidence-packs/:id', 'GET /v1/evidence-packs/:id/download'],
  },
} as const satisfies Readonly<Record<string, RouteGroup>>;

/** A route of the table in no group or in two, and a row of a group that the table does not hold. */
export function groupProblems(routes: readonly string[], groups: Readonly<Record<string, RouteGroup>>): readonly string[] {
  const rows = Object.values(groups).flatMap((group) => group.rows);
  return [
    ...routes.filter((route) => !rows.includes(route)).map((route) => `${route}: in no group`),
    ...rows.filter((row, at) => rows.indexOf(row) !== at).map((row) => `${row}: in two groups`),
    ...[...new Set(rows)].filter((row) => !routes.includes(row)).map((row) => `${row}: a group row that is not a route of the table`),
  ];
}
