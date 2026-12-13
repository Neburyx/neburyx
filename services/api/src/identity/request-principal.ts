import type { PrincipalResolver } from '@neburyx/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppStore } from '../app-store.js';
import { isRoutePermission } from '../permissions.js';
import type { Principal } from '../seams/seams.js';

const resolved = new WeakMap<FastifyRequest, Principal>();

export function localPrincipalResolver(store: Pick<AppStore, 'localPrincipal'>): PrincipalResolver {
  return { resolve: () => store.localPrincipal() };
}

export function principalOf(request: FastifyRequest): Principal {
  const principal = resolved.get(request);
  if (principal === undefined) throw new Error('no person was resolved for this request');
  return principal;
}

/** Resolves the person of every request of a `principal` route once, before its body is read. */
export function resolvePrincipals(app: FastifyInstance, resolver: PrincipalResolver): void {
  app.addHook('onRequest', async (request) => {
    if (request.is404) return;
    const permission: unknown = request.routeOptions.config.permission;
    if (!isRoutePermission(permission)) throw new Error('the route declares no known permission');
    if (permission === 'public') return;
    const principal = await resolveOrFail(resolver, request);
    if (principal !== undefined) resolved.set(request, principal);
  });
}

async function resolveOrFail(resolver: PrincipalResolver, request: FastifyRequest): Promise<Principal | undefined> {
  try {
    return await resolver.resolve({ method: request.method, cookie: request.headers.cookie, origin: request.headers.origin, clientAddress: request.ip });
  } catch {
    // a resolver's own error must not choose the answer: an application error thrown here would otherwise set the status and code
    throw new Error('the person of the request could not be resolved');
  }
}
