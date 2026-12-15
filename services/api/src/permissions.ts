import type { FastifyRequest } from 'fastify';

const ROUTE_PERMISSIONS = ['public', 'principal'] as const;

export type RoutePermission = (typeof ROUTE_PERMISSIONS)[number];

export interface RegisteredRoute {
  readonly method: string;
  readonly url: string;
  readonly permission: unknown;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    readonly permission?: RoutePermission;
    /** A person with no role may call the route. */
    readonly withoutRole?: true;
    /** A `GET` that can change stored data or files. */
    readonly changesOnRead?: true;
    /** Runs ahead of every check of the request; throws to turn the caller away. */
    readonly refuseFirst?: (request: FastifyRequest) => Promise<void>;
    /** A route that opens in a tab, so it asks for no proof; its handler refuses a navigation another site started. */
    readonly navigation?: true;
    /** A route of sign-in: no answer of it may be stored. */
    readonly signIn?: true;
  }
}

export function isRoutePermission(value: unknown): value is RoutePermission {
  return ROUTE_PERMISSIONS.some((permission) => permission === value);
}

export function routesWithoutPermission(routes: readonly RegisteredRoute[]): readonly RegisteredRoute[] {
  return routes.filter((route) => !isRoutePermission(route.permission));
}
