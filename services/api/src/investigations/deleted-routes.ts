/** Every route that takes an investigation ID, with whether a deleted investigation is reachable through it. Adding a route with an investigation ID to the API means adding it here and proving it in the integration test; the architecture test fails until it is. */
export const DELETED_INVESTIGATION_ROUTES: Readonly<Record<string, 'unreachable' | 'restores' | 'unavailable' | 'oversight'>> = {
  'GET /v1/investigations/:id': 'unreachable',
  // another person's, for a signed-in Administrator only: that a deleted one is not found there is proved in oversight-open.integration.test.ts
  'GET /v1/investigations/:id/oversight': 'oversight',
  'PUT /v1/investigations/:id': 'unreachable',
  'DELETE /v1/investigations/:id': 'unreachable',
  'PUT /v1/investigations/:id/draft': 'unreachable',
  'POST /v1/investigations/:id/status': 'unreachable',
  'POST /v1/investigations/:id/restore': 'restores',
  'GET /v1/investigations/:id/views': 'unreachable',
  'POST /v1/investigations/:id/views': 'unreachable',
  'PUT /v1/investigations/:id/views/:viewId': 'unreachable',
  'POST /v1/investigations/:id/views/:viewId/restore': 'unreachable',
  'POST /v1/investigations/:id/views/:viewId/delete': 'unreachable',
  // answers EVIDENCE_UNAVAILABLE in a build with no evidence code, the same for every ID, and reads no record; with the code, its own route reads the investigation as any route of the caller's does
  'POST /v1/investigations/:id/evidence-packs': 'unavailable',
  // the list of the packs of one investigation: the same refusal in a build with no evidence code; with the code, the route reads the investigation as the capture route does
  'GET /v1/investigations/:id/evidence-packs': 'unavailable',
};
