import { MASK_FLOOR_HEADER } from '@neburyx/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { principalOf } from '../identity/request-principal.js';
import { masksByPolicy, type PolicyProvider } from '../seams/seams.js';

/** The routes that take `mask`, and where: every route of the API document that does, the extension's included (a test holds the two equal). */
export const MASKED_ROUTES: Readonly<Record<string, 'body' | 'query'>> = {
  'GET /v1/assistant/investigations/:id/thread': 'query',
  'GET /v1/edges/:ref': 'query',
  'GET /v1/entities/:sourceId/:entityType/:stableId': 'query',
  'GET /v1/investigations/:id/checked-list': 'query',
  'GET /v1/investigations/:id/draft/ai-notes': 'query',
  'GET /v1/investigations/:id/screenings/:screeningId': 'query',
  'GET /v1/source-links/:ref': 'query',
  'POST /v1/agent/investigations/:id/runs': 'body',
  'POST /v1/ask': 'body',
  'POST /v1/ask/continue': 'body',
  'POST /v1/assistant/turns': 'body',
  'POST /v1/entities/lookup': 'body',
  'POST /v1/graph/coverage': 'body',
  'POST /v1/graph/derived-neighbors': 'body',
  'POST /v1/graph/expand': 'body',
  'POST /v1/graph/paths': 'body',
  'POST /v1/graph/preview-expansion': 'body',
  'POST /v1/graph/read-refs': 'body',
  'POST /v1/investigations': 'body',
  'POST /v1/investigations/:id/evidence-packs': 'body',
  'POST /v1/investigations/:id/exports': 'body',
  'POST /v1/lookup/prepare': 'body',
  'POST /v1/lookup/send': 'body',
  'POST /v1/patterns/:id/run': 'body',
  'POST /v1/patterns/preview': 'body',
  'POST /v1/patterns/run': 'body',
  'POST /v1/patterns/validate': 'body',
  'POST /v1/search/entities': 'body',
  'POST /v1/search/entities/more': 'body',
  'POST /v1/summary': 'body',
  'POST /v1/templates/:id/run': 'body',
};

/** What a request whose mask was raised sent, and whether it is a body that had not asked for the mask; absent for every other request. */
const sent = new WeakMap<FastifyRequest, { readonly body: unknown; readonly unasked: boolean }>();

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A request with `mask: true` when the given one could carry it; a mask of another kind is left for the route to refuse. */
function masked(value: unknown, readable: (mask: unknown) => boolean, on: true | 'true'): unknown {
  if (!isObject(value)) return value;
  const mask = value['mask'];
  return mask === undefined || readable(mask) ? { ...value, mask: on } : value;
}

/**
 * For a person the policy masks, every masked route reads its request as one with `mask` on, so nothing that works on the request before or after the gate (a key, a cache, a header, a refusal) treats it as unmasked.
 * The gate masks on its own as well; this is not what keeps the values out of an answer. A policy that cannot answer fails the request.
 */
export function raiseMaskFloor(app: FastifyInstance, policy: PolicyProvider): void {
  app.addHook('preHandler', async (request, reply) => {
    const where = MASKED_ROUTES[`${request.method} ${request.routeOptions.url ?? ''}`];
    if (where === undefined || !(await masksByPolicy(policy, principalOf(request)))) return;
    // the client locks its own switch on this: nothing in the content of an answer says it
    void reply.header(MASK_FLOOR_HEADER, 'policy');
    sent.set(request, { body: request.body, unasked: where === 'body' && !(isObject(request.body) && request.body['mask'] === true) });
    if (where === 'body') request.body = masked(request.body, (mask) => typeof mask === 'boolean', true);
    else request.query = masked(request.query, (mask) => mask === 'true' || mask === 'false', 'true');
  });
}

/** Whether the floor turned on the mask of this request's body though it had not asked for it. */
export const maskWasRaised = (request: FastifyRequest): boolean => sent.get(request)?.unasked === true;

/**
 * The body an idempotency key is bound to: what the client sent, and, under the masking policy, the fact that the answer was made under it.
 * So a key never hands a person under the policy an answer made without it, and a changed `mask` is still another request.
 */
export function replayedBodyOf(request: FastifyRequest): unknown {
  const raised = sent.get(request);
  return raised === undefined ? request.body : { underMaskingPolicy: raised.body ?? null };
}
