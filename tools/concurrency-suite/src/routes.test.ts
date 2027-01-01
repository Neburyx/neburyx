import { afterEach, describe, expect, it } from 'vitest';
import type { CaseSummarizer } from '@neburyx/contracts';
import { createCopyToNotesRoute, createReadAiNotesRoute, createSummaryRoute, guardAiRouteGroup } from '@neburyx/ee-ask';
import { startRig, type Rig } from './rig.js';

const SUMMARIZER: CaseSummarizer = { maxElements: 300, availability: () => ({ available: true }), summarize: async () => ({ status: 'ok', sentences: [], citations: [], coverage: { retrieval: '0 shown', summary: 'No sentence was kept.' }, removedCount: 0, sent: '', model: 'stub', calls: 1, summaryToken: 'v1.stub' }) };
const SUMMARY = { extension: { name: 'summary', routeGroups: [guardAiRouteGroup({ routes: [createSummaryRoute(), createCopyToNotesRoute({ tokenKeys: () => undefined, durable: () => undefined }), createReadAiNotesRoute({ maxRefs: () => 300, durable: () => undefined })] })] }, caseSummarizer: SUMMARIZER } as const;

let rig: Rig;
afterEach(() => rig.close());

/** The routes whose slots, rate and breaker this suite drives through the rig (`Route` of `rig.ts`). */
const IN_THE_RIG: readonly string[] = [
  'GET /v1/entities/:sourceId/:entityType/:stableId',
  'GET /v1/edges/:ref',
  'GET /v1/source-links/:ref',
  'POST /v1/graph/derived-neighbors',
  'POST /v1/summary',
];

/** Every other route under /v1, with where it is covered or why it needs no case: each read takes its slot in the gate and its count in the request limiter, whatever the route. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  'POST /v1/entities/lookup': 'counted in rate-routes.test.ts; the slot is the gate\'s, as for the entity read',
  'POST /v1/search/entities': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/search/entities/more': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/graph/preview-expansion': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/graph/paths': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/graph/expand': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/investigations': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/templates/:id/run': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/patterns/run': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/graph/coverage': 'reads no source',
  'POST /v1/patterns/:id/run': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/patterns/validate': 'reads no source: it answers from the mapping and the definition, and takes no read slot',
  'PUT /v1/patterns/:id': 'reads no source: it writes to the application database and takes no read slot',
  'DELETE /v1/patterns/:id': 'reads no source: it writes to the application database and takes no read slot',
  'GET /v1/patterns': 'reads no source: it reads the application database and takes no read slot',
  'POST /v1/patterns': 'reads no source: it writes to the application database and takes no read slot',
  'POST /v1/patterns/:id/copy': 'reads no source: it writes to the application database and takes no read slot',
  'POST /v1/patterns/preview': 'reads no source: it answers from the mapping and the definition, and takes no read slot',
  'POST /v1/graph/read-refs': 'counted in rate-routes.test.ts; the slot is the gate\'s',
  'POST /v1/sources/:id/test': 'counted in rate-routes.test.ts; it runs the source tester, not a gate read',
  'POST /v1/investigations/:id/draft/ai-notes': 'reads no source: it opens a token and writes to the application database, and takes no read slot',
  'GET /v1/investigations/:id/draft/ai-notes': 'counted once for the whole read, by the access check of the elements reader; its inner reads count no further (`countRate: false`), and the slot is the gate\'s; an empty list reads no source',
  'GET /v1/auth/sign-in': 'reads no source: it answers the sign-in mode from the mapping, to anyone',
  'GET /v1/me': 'reads no source',
  'GET /v1/lookup/destinations': 'reads no source: the destinations the operator configured, held in memory',
  'POST /v1/lookup/prepare': 'reads one entity through the gate under the person\'s own read slot and rate, like the entity lookup',
  'POST /v1/lookup/send': 'reads one entity through the gate before it sends; one outside lookup per person at a time, in memory',
  'POST /v1/lookup/deny': 'reads no source: it uses an approval up',
  'GET /v1/watchlists': 'reads no source: it lists the operator\'s approved lists held in memory and takes no read slot',
  'GET /v1/me/preferences': 'reads no source: it reads the application database and takes no read slot',
  'PUT /v1/me/preferences': 'reads no source: it writes to the application database and takes no read slot',
  'GET /v1/ai/status': 'reads no source',
  'GET /v1/evidence-packs/status': 'reads no source',
  'GET /v1/investigations/:id/evidence-packs': 'reads no source: it lists stored packs, and the application database only',
  'GET /v1/evidence-packs': 'reads no source: it lists stored packs, and the application database only',
  'GET /v1/evidence-packs/:id': 'reads no source: it reads a stored pack, and the application database and the file only',
  'GET /v1/evidence-packs/:id/download': 'reads no source: it reads a stored pack, and the application database and the file only',
  'POST /v1/investigations/:id/evidence-packs': 'listed in rate-routes.test.ts: the route takes no request count of its own; each read of the capture takes its slot in the gate',
  'GET /v1/sources': 'reads no source',
  'GET /v1/admin/overview': 'reads no source',
  'GET /v1/admin/teams': 'reads no source',
  'GET /v1/admin/teams/:id/members': 'reads no source',
  'POST /v1/admin/teams': 'reads no source',
  'PUT /v1/admin/teams/:id': 'reads no source',
  'DELETE /v1/admin/teams/:id': 'reads no source',
  'POST /v1/admin/teams/:id/members': 'reads no source',
  'DELETE /v1/admin/teams/:id/members/:userId': 'reads no source',
  'GET /v1/admin/users': 'reads no source',
  'GET /v1/admin/invites': 'reads no source',
  'DELETE /v1/admin/invites/:id': 'reads no source',
  'GET /v1/admin/users/:id/grants': 'reads no source',
  'PUT /v1/admin/users/:id/grants': 'reads no source',
  'PUT /v1/admin/users/:id/role': 'reads no source',
  'POST /v1/admin/users/:id/reset-password': 'reads no source',
  'POST /v1/admin/users/:id/reset-mfa': 'reads no source',
  'POST /v1/admin/users/:id/disable': 'reads no source',
  'POST /v1/admin/users/:id/enable': 'reads no source',
  'POST /v1/admin/users/:id/transfer-investigations': 'reads no source',
  'POST /v1/admin/users': 'reads no source',
  'GET /v1/admin/sources': 'reads no source',
  'GET /v1/admin/policies/limits': 'reads no source',
  'GET /v1/admin/ai-data': 'reads no source',
  'POST /v1/admin/ai-data/connection-test': 'reads no source',
  'GET /v1/admin/settings': 'reads no source',
  'PUT /v1/admin/settings/:key': 'reads no source',
  'PUT /v1/admin/policies/limits': 'reads no source',
  'GET /v1/admin/audit': 'reads no source: the audit trail, from the application database only',
  'GET /v1/sources/:id/profile': 'reads no source',
  'GET /v1/templates': 'reads no source',
  'GET /v1/investigations': 'reads no source',
  'GET /v1/investigations/:id': 'reads no source',
  'GET /v1/investigations/:id/oversight': 'as GET /v1/investigations/:id: no source read but for a person something is hidden from, whose one check of the stored references is counted in the request limiter and takes its slot in the gate',
  'PUT /v1/investigations/:id/draft': 'reads no source',
  'PUT /v1/investigations/:id': 'reads no source',
  'DELETE /v1/investigations/:id': 'reads no source',
  'POST /v1/investigations/:id/restore': 'reads no source',
  'POST /v1/investigations/:id/views/:viewId/delete': 'reads no source',
  'POST /v1/investigations/:id/status': 'reads no source',
  'POST /v1/investigations/:id/views': 'reads no source',
  'POST /v1/investigations/:id/views/:viewId/restore': 'reads no source',
  'GET /v1/views': 'reads no source',
  'GET /v1/investigations/:id/views': 'reads no source',
  'PUT /v1/investigations/:id/views/:viewId': 'reads no source',
};

/** The routes under /v1 that neither the rig nor the list above names. */
export const unlisted = (routes: readonly string[], inRig: readonly string[] = IN_THE_RIG): string[] => routes.filter((key) => key.split(' ')[1]?.startsWith('/v1') === true && !inRig.includes(key) && !(key in ELSEWHERE));

describe('every route under /v1 has a place in this suite', () => {
  it('is driven by the rig or listed with a reason, so a new route cannot be left out', async () => {
    rig = await startRig(SUMMARY);
    expect(rig.routes.length).toBeGreaterThan(10);
    expect(unlisted(rig.routes)).toEqual([]);
    for (const key of IN_THE_RIG) expect(rig.routes, key).toContain(key);
    for (const key of Object.keys(ELSEWHERE)) expect(rig.routes, key).toContain(key);
  });

  it('fails when a route the rig drives is taken out of its list, and for a new route', async () => {
    rig = await startRig(SUMMARY);
    expect(unlisted(rig.routes, IN_THE_RIG.filter((key) => key !== 'POST /v1/graph/derived-neighbors'))).toEqual(['POST /v1/graph/derived-neighbors']);
    expect(unlisted([...rig.routes, 'GET /v1/new-read/:id'])).toEqual(['GET /v1/new-read/:id']);
  });
});
