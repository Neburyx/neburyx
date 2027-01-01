import { ANONYMOUS_ACTOR_ID, type AuditSink, type PrincipalResolver } from '@neburyx/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppStore } from '../app-store.js';
import { ROUTE_RULES } from '../audit/route-rules.js';
import type { RequestIdentity } from './request-checks.js';
import { AppError } from '../errors.js';
import { isRoutePermission } from '../permissions.js';
import type { Principal } from '../seams/seams.js';

const ACCESS_DENIED_ACTION = 'access.denied';

const resolved = new WeakMap<FastifyRequest, Principal>();

export function localPrincipalResolver(store: Pick<AppStore, 'localPrincipal'>): PrincipalResolver {
  return { resolve: () => store.localPrincipal() };
}

export function principalOf(request: FastifyRequest): Principal {
  const principal = resolved.get(request);
  if (principal === undefined) throw new Error('no person was resolved for this request');
  return principal;
}

/** The person of the request where one was resolved: none on a public route, or a request refused before it. */
export const resolvedPrincipalOf = (request: FastifyRequest): Principal | undefined => resolved.get(request);

/** Puts the person of this request, with what the request has since been permitted, in the place of the one resolved for it. */
export function replacePrincipal(request: FastifyRequest, principal: Principal): void {
  resolved.set(request, principal);
}

/** Resolves the person of every request of a `principal` route once, and refuses the request before its body is read when there is none, or when the person has no role and the route needs one. */
export function resolvePrincipals(app: FastifyInstance, resolver: PrincipalResolver, audit: AuditSink, identity?: RequestIdentity): void {
  const refused = (request: FastifyRequest, actorId: string): Promise<void> => audit.record({ actorId, actorRole: null, action: ACCESS_DENIED_ACTION, result: 'denied', traceId: request.id });

  // a route its audit rule names, asked by a request that carries nothing: the one refusal that leaves no event
  const unrecorded = (request: FastifyRequest): boolean =>
    ROUTE_RULES[`${request.method} ${request.routeOptions.url ?? ''}`]?.refusalWithoutCredential === 'unrecorded' &&
    request.headers.authorization === undefined &&
    resolver.carriesCredential?.({ cookie: request.headers.cookie }) === false;

  app.addHook('onRequest', async (request) => {
    if (request.is404) return;
    const permission: unknown = request.routeOptions.config.permission;
    if (!isRoutePermission(permission)) throw new Error('the route declares no known permission');
    if (permission === 'public') return;
    const principal = await resolveOrFail((input) => resolver.resolve(input), request, identity === undefined ? request.ip : identity.clientAddress(request));
    if (principal === undefined) {
      if (!unrecorded(request)) await refused(request, ANONYMOUS_ACTOR_ID);
      throw new AppError('UNAUTHENTICATED');
    }
    if (principal.role === null && request.routeOptions.config.withoutRole !== true) {
      await refused(request, principal.id);
      throw new AppError('ACCESS_DENIED');
    }
    resolved.set(request, principal);
    // a request is at work for its session only once nothing above has refused it
    await identity?.accepted(request);
  });
}

/** Reads the person of a request again from what it arrived with; absent where the person of a request cannot change. */
export function personAgainOf({ again }: PrincipalResolver, identity?: RequestIdentity): ((request: FastifyRequest) => Promise<Principal | undefined>) | undefined {
  if (again === undefined) return undefined;
  return (request) => resolveOrFail((input) => again(input), request, identity === undefined ? request.ip : identity.clientAddress(request));
}

async function resolveOrFail(resolve: PrincipalResolver['resolve'], request: FastifyRequest, clientAddress: string | undefined): Promise<Principal | undefined> {
  try {
    return await resolve({ method: request.method, cookie: request.headers.cookie, origin: request.headers.origin, ...(clientAddress === undefined ? {} : { clientAddress }) });
  } catch {
    // a resolver's own error must not choose the answer: an application error thrown here would otherwise set the status and code
    throw new Error('the person of the request could not be resolved');
  }
}
