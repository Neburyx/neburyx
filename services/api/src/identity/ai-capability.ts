import type { RouteCapability } from '../permissions.js';

export const AI_ROUTE_CAPABILITY: RouteCapability = {
  needs: 'ai',
  auditAction: 'ai.route_refused',
  refusal: 'role-not-allowed',
  about: async () => ({ detail: { reason: 'role-not-allowed' } }),
};
