import { MASK_FLOOR_HEADER, MASK_SOURCE_HEADER } from '@neburyx/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError, RulesRefusal } from '../errors.js';
import { replacePrincipal, principalOf } from '../identity/request-principal.js';
import { decidesOnSources, sourceDecisionOf } from '../identity/source-decision.js';
import { personDecisionOf, type PolicyProvider } from '../seams/seams.js';
import { restrictionOf } from '../mapping/narrow.js';
import { permittedToReveal } from './reveal-permit.js';
import type { RevealedSource, RevealRecorder } from './reveal.js';

/**
 * How the source of a request is told: a parameter of its path, its body, the reference in its path, or the record it names.
 * A `served-record` is known only to the route that reads it, which asks through `revealValuesOf`.
 */
export type SourceFrom = 'path' | 'body' | 'edge-ref' | 'link-ref' | 'investigation' | 'body-investigation' | 'pattern' | 'export-file' | 'approval' | 'served-record';

/**
 * The routes that take `mask`, each with where it takes it and how the source of its request is told: every route of the API document that takes one, the extension's included (a test holds the two equal).
 * No route outside this list permits a reveal.
 */
const ROUTES: Readonly<Record<string, readonly ['body' | 'query', SourceFrom]>> = {
  'GET /v1/agent/investigations/:id/runs/:runId': ['query', 'investigation'],
  'GET /v1/agent/investigations/:id/runs/:runId/checked-list': ['query', 'investigation'],
  'GET /v1/agent/investigations/:id/runs/:runId/continuation': ['query', 'investigation'],
  'GET /v1/agent/investigations/:id/runs/:runId/result': ['query', 'investigation'],
  'GET /v1/assistant/investigations/:id/thread': ['query', 'investigation'],
  'GET /v1/edges/:ref': ['query', 'edge-ref'],
  'GET /v1/entities/:sourceId/:entityType/:stableId': ['query', 'path'],
  'GET /v1/evidence-packs/:id': ['query', 'served-record'],
  'GET /v1/evidence-packs/:id/download': ['query', 'served-record'],
  'GET /v1/exports/:id/download': ['query', 'export-file'],
  'GET /v1/investigations/:id/checked-list': ['query', 'investigation'],
  'GET /v1/investigations/:id/draft/ai-notes': ['query', 'investigation'],
  'GET /v1/investigations/:id/screenings/:screeningId': ['query', 'investigation'],
  'GET /v1/source-links/:ref': ['query', 'link-ref'],
  'POST /v1/agent/investigations/:id/runs': ['body', 'investigation'],
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': ['body', 'investigation'],
  'POST /v1/ask': ['body', 'body'],
  'POST /v1/ask/continue': ['body', 'body'],
  'POST /v1/assistant/turns': ['body', 'body-investigation'],
  'POST /v1/entities/lookup': ['body', 'body'],
  'POST /v1/graph/coverage': ['body', 'body'],
  'POST /v1/graph/derived-neighbors': ['body', 'body'],
  'POST /v1/graph/expand': ['body', 'body'],
  'POST /v1/graph/paths': ['body', 'body'],
  'POST /v1/graph/preview-expansion': ['body', 'body'],
  'POST /v1/graph/read-refs': ['body', 'body'],
  'POST /v1/investigations': ['body', 'body'],
  'POST /v1/investigations/:id/checked-lists': ['body', 'investigation'],
  'POST /v1/investigations/:id/draft/ai-notes': ['body', 'investigation'],
  'POST /v1/investigations/:id/evidence-packs': ['body', 'investigation'],
  'POST /v1/investigations/:id/exports': ['body', 'investigation'],
  'POST /v1/lookup/prepare': ['body', 'body-investigation'],
  'POST /v1/lookup/send': ['body', 'approval'],
  'POST /v1/patterns/:id/run': ['body', 'pattern'],
  'POST /v1/patterns/preview': ['body', 'body'],
  'POST /v1/patterns/run': ['body', 'body'],
  'POST /v1/patterns/validate': ['body', 'body'],
  'POST /v1/search/entities': ['body', 'body'],
  'POST /v1/search/entities/more': ['body', 'body'],
  'POST /v1/summary': ['body', 'body-investigation'],
  'POST /v1/templates/:id/run': ['body', 'body'],
};

export const MASKED_ROUTES: Readonly<Record<string, 'body' | 'query'>> = Object.fromEntries(Object.entries(ROUTES).map(([route, [where]]) => [route, where]));

export const SOURCE_FROM: Readonly<Record<string, SourceFrom>> = Object.fromEntries(Object.entries(ROUTES).map(([route, [, from]]) => [route, from]));

/** What a request whose mask was raised sent, and whether it is a body that had not asked for the mask; absent for every other request. */
const sent = new WeakMap<FastifyRequest, { readonly body: unknown; readonly unasked: boolean; readonly askedForValues: boolean }>();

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
 *
 * A person who may reveal on the request's source is masked too, without the lock the header tells of, and reads without the mask only when the request says so in so many words and the reveal is on record.
 * Without a `recorder` no request is ever permitted.
 */
export function raiseMaskFloor(app: FastifyInstance, policy: PolicyProvider, recorder?: RevealRecorder): void {
  app.addHook('preHandler', async (request, reply) => {
    const route = `${request.method} ${request.routeOptions.url ?? ''}`;
    const where = MASKED_ROUTES[route];
    if (where === undefined) return;
    const from = SOURCE_FROM[route];
    const person = await decidedBy(request, () => personDecisionOf(policy, { principal: principalOf(request) }));
    // a refused decision masks: it is never read as the Community answer
    if (person.allowed && !person.maskSensitive) return;
    const named = person.allowed && recorder !== undefined && from !== undefined ? await decidedSource(from, request, policy, recorder) : undefined;
    const reveal = named?.mayReveal === undefined ? undefined : { ...named, permitted: named.mayReveal };
    if (reveal !== undefined && asksForValues(request, where)) {
      if (reveal.permitted) {
        // a file made with values writes an event for each time it is handed out
        await recorder?.record(request, reveal, from === 'export-file');
        replacePrincipal(request, permittedToReveal(principalOf(request), reveal.sourceId, reveal.policyVersion));
        return;
      }
      await recorder?.refused(request, reveal);
    }
    // the client locks its own switch on this: nothing in the content of an answer says it
    const routeAsks = from === 'served-record' && person.allowed && person.mayReveal === true;
    if (reveal?.permitted !== true && !routeAsks) {
      void reply.header(MASK_FLOOR_HEADER, 'policy');
      if (named !== undefined) void reply.header(MASK_SOURCE_HEADER, named.sourceId);
    }
    sent.set(request, { body: request.body, unasked: where === 'body' && !(isObject(request.body) && request.body['mask'] === true), askedForValues: asksForValues(request, where) });
    if (where === 'body') request.body = masked(request.body, (mask) => typeof mask === 'boolean', true);
    else request.query = masked(request.query, (mask) => mask === 'true' || mask === 'false', 'true');
  });
}

/** `ExtensionRequest.revealValues` of one request: the decision on the source, the request's own `mask=false`, and an event for this call alone. */
export function revealValuesOf(policy: PolicyProvider, recorder: RevealRecorder, request: FastifyRequest): (sourceId: string) => Promise<boolean> {
  return async (sourceId) => {
    if (!(sent.get(request)?.askedForValues ?? asksForValues(request, 'query'))) return false;
    const decision = await decidedBy(request, () => sourceDecisionOf(policy, { principal: principalOf(request), sourceId }, recorder.declaredTypesOf));
    if (!decision.allowed || decision.mayReveal === undefined) return false;
    const revealed = { sourceId, policyVersion: decision.policyVersion, restriction: restrictionOf(decision) };
    if (!decision.mayReveal) {
      await recorder.refused(request, revealed);
      return false;
    }
    await recorder.record(request, revealed, true);
    return true;
  };
}

/** Whatever the policy throws is answered as one fault: it may not choose this answer. */
async function decidedBy<T>(request: FastifyRequest, decide: () => Promise<T>): Promise<T> {
  try {
    return await decide();
  } catch (error) {
    if (error instanceof RulesRefusal) throw error;
    request.log.warn({ event: 'identity.capability_check_failed' }, 'what the person may do could not be read; the request is not run');
    throw new AppError('INTERNAL_ERROR');
  }
}

/** Whether the request says in so many words that it wants no mask. */
function asksForValues(request: FastifyRequest, where: 'body' | 'query'): boolean {
  const from: unknown = where === 'body' ? request.body : request.query;
  return isObject(from) && from['mask'] === (where === 'body' ? false : 'false');
}

/** The source of the request, the version of the decision on it and what it says of a reveal; `undefined` when the route names none or the person may not read it. */
async function decidedSource(from: SourceFrom, request: FastifyRequest, policy: PolicyProvider, recorder: RevealRecorder): Promise<(RevealedSource & { readonly mayReveal: boolean | undefined }) | undefined> {
  // a policy that can permit no reveal is not asked about the source a second time
  if (!decidesOnSources(policy)) return undefined;
  const named = await recorder.sourceOf(from, request);
  if (named === undefined) return undefined;
  const { sourceId, configured } = named;
  // asked for an ID the mapping does not hold too, so that a policy that fails answers both alike
  const decision = await decidedBy(request, () => sourceDecisionOf(policy, { principal: principalOf(request), sourceId }, recorder.declaredTypesOf));
  return configured && decision.allowed ? { sourceId, policyVersion: decision.policyVersion, mayReveal: decision.mayReveal, restriction: restrictionOf(decision) } : undefined;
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
