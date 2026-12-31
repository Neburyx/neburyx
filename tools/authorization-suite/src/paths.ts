/** The ways the application releases something of a source, with the routes of each. A route added to the application has to be listed here. */
export const PATHS: Readonly<Record<string, readonly string[]>> = {
  search: ['POST /v1/search/entities', 'POST /v1/search/entities/more'],
  expand: ['POST /v1/graph/expand'],
  counts: ['POST /v1/graph/preview-expansion', 'POST /v1/graph/coverage'],
  'derived-links': ['POST /v1/graph/derived-neighbors'],
  'entity-and-edge-reads': ['GET /v1/entities/:sourceId/:entityType/:stableId', 'POST /v1/entities/lookup', 'GET /v1/edges/:ref', 'GET /v1/source-links/:ref', 'POST /v1/graph/read-refs'],
  paths: ['POST /v1/graph/paths'],
  'patterns-and-templates': [
    'GET /v1/patterns',
    'POST /v1/patterns',
    'PUT /v1/patterns/:id',
    'DELETE /v1/patterns/:id',
    'POST /v1/patterns/:id/copy',
    'POST /v1/patterns/:id/run',
    'POST /v1/patterns/run',
    'POST /v1/patterns/preview',
    'POST /v1/patterns/validate',
    'POST /v1/templates/:id/run',
  ],
  ask: ['POST /v1/ask', 'POST /v1/ask/continue'],
  'assistant-and-summary': [
    'POST /v1/assistant/turns',
    'GET /v1/assistant/threads',
    'POST /v1/assistant/threads/lookup',
    'GET /v1/assistant/investigations/:id/thread',
    'POST /v1/assistant/investigations/:id/thread/clear',
    'GET /v1/investigations/:id/screenings/:screeningId',
    'POST /v1/summary',
  ],
  'agent-runs-lists-and-notes': [
    'GET /v1/agent/plan',
    'POST /v1/agent/investigations/:id/runs',
    'GET /v1/agent/investigations/:id/runs/:runId',
    'GET /v1/agent/investigations/:id/runs/:runId/result',
    'POST /v1/agent/investigations/:id/runs/:runId/cancel',
    'GET /v1/agent/investigations/:id/runs/:runId/continuation',
    'POST /v1/agent/investigations/:id/runs/:runId/continuation',
    'GET /v1/agent/investigations/:id/runs/:runId/checked-list',
    'GET /v1/investigations/:id/checked-list',
    'POST /v1/investigations/:id/checked-lists',
    'GET /v1/investigations/:id/draft/ai-notes',
    'POST /v1/investigations/:id/draft/ai-notes',
  ],
  'saved-work': [
    'GET /v1/investigations',
    'POST /v1/investigations',
    'GET /v1/investigations/:id',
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
  ],
  exports: ['POST /v1/investigations/:id/exports', 'GET /v1/exports/:id', 'GET /v1/exports/:id/download'],
  'evidence-packs': ['GET /v1/evidence-packs', 'GET /v1/evidence-packs/status', 'GET /v1/evidence-packs/:id', 'GET /v1/evidence-packs/:id/download', 'GET /v1/investigations/:id/evidence-packs', 'POST /v1/investigations/:id/evidence-packs'],
  'outside-lookups': ['POST /v1/lookup/prepare', 'POST /v1/lookup/send', 'POST /v1/lookup/deny'],
  listings: [
    'GET /v1/sources',
    'GET /v1/admin/sources',
    'GET /v1/admin/overview',
    'GET /v1/admin/users',
    'GET /v1/admin/invites',
    'DELETE /v1/admin/invites/:id',
    'GET /v1/admin/audit',
    'POST /v1/admin/audit/exports',
    'GET /v1/admin/users/:id/grants',
    'GET /v1/sources/:id/profile',
    'POST /v1/sources/:id/test',
    'GET /v1/templates',
    'GET /v1/lookup/destinations',
    'GET /v1/watchlists',
    'GET /v1/ai/status',
    'GET /v1/me',
    'GET /v1/me/preferences',
  ],
  // a check of the signature and the expiry of a link into a source
  'signed-and-deep-links': ['POST /v1/auth/links/verify'],
  // another person's investigation; their list is the saved work's list with `oversight=true`
  oversight: ['GET /v1/investigations/:id/oversight'],
};

const ACCOUNT = 'sign-in and a person’s own sign-in secrets: it reads the accounts, never a source';

/** Routes that release nothing of a source, each with why. */
export const RELEASING_NOTHING: Readonly<Record<string, string>> = {
  'GET /healthz': 'a health probe',
  'GET /readyz': 'a readiness probe: whether the parts answer, with no data',
  'GET /v1/auth/sign-in': ACCOUNT,
  'POST /v1/auth/logout': ACCOUNT,
  'POST /v1/auth/oidc/login': ACCOUNT,
  'GET /v1/auth/oidc/callback': ACCOUNT,
  'GET /v1/auth/oidc/logout': ACCOUNT,
  'POST /v1/auth/local/login': ACCOUNT,
  'POST /v1/auth/local/mfa': ACCOUNT,
  'POST /v1/auth/local/links/redeem': ACCOUNT,
  'POST /v1/me/password': ACCOUNT,
  'PUT /v1/me/preferences': 'writes the person’s own settings',
  'GET /v1/admin/policies/limits': 'the limits configured and saved for a source and who saved them, read from the mapping file and the application’s own database',
  'GET /v1/admin/ai-data': 'the model and destinations of the AI features, read from the deployment’s settings',
  'POST /v1/admin/ai-data/connection-test': 'calls the configured models with a fixed text, read from the deployment’s settings',
  'GET /v1/admin/settings': 'the console’s switches and their latest changes, read from the deployment’s settings and the application’s own database',
  'PUT /v1/admin/settings/:key': 'writes one switch of the console and answers it',
  'PUT /v1/admin/policies/limits': 'saves the limits of one source to the application’s own database and answers the version alone; nothing of the source is read',
  'PUT /v1/admin/users/:id/grants': 'writes the grants of a person, and releases only their new version',
  'PUT /v1/admin/users/:id/role': 'changes the role of one account, and releases only its new version',
  'POST /v1/admin/users/:id/disable': 'disables one account, and releases only its new version',
  'POST /v1/admin/users/:id/enable': 'enables one account, and releases only its new version',
  'POST /v1/admin/users': 'writes one invite, and releases only its link to the Administrator who made it',
};

export const CONCERNS: readonly string[] = ['source grant', 'role', 'hidden types', 'derived links', 'counts', 'masked values', 'conditions on a masked property', 'access changed since'];

export const cellOf = (path: string, concern: string): string => `${path} · ${concern}`;
export const CELLS: readonly string[] = Object.keys(PATHS).flatMap((path) => CONCERNS.map((concern) => cellOf(path, concern)));

/** The test that holds the API's list of routes, which the route check reads, to the routes the application registers. */
export const ROUTE_LIST_TEST = 'services/api/src/audit/route-rules.test.ts';
