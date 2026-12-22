import type { RouteCapability } from '../permissions.js';

/** What every route of an AI feature needs: a person whose role may not use AI features is refused before anything is read or sent to a provider. */
export const AI_ROUTE_CAPABILITY: RouteCapability = {
  needs: 'ai',
  auditAction: 'ai.route_refused',
  refusal: 'role-not-allowed',
  about: async () => ({ detail: { reason: 'role-not-allowed' } }),
};
