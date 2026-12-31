import type { FastifyInstance } from 'fastify';
import { AppError } from '../errors.js';
import { personDecisionOf, type AuditSink, type PolicyProvider } from '../seams/seams.js';
import { principalOf } from './request-principal.js';

const DEFAULT_REFUSAL_ACTION = 'access.denied';

/** Refuses, before its handler runs, a route whose capability the person does not hold. A policy that cannot be asked fails the request, so nothing runs. */
export function enforceRouteCapabilities(app: FastifyInstance, policy: PolicyProvider, audit: AuditSink): void {
  app.addHook('preHandler', async (request) => {
    const capability = request.routeOptions.config.capability;
    if (capability === undefined) return;
    const principal = principalOf(request);
    let decision;
    try {
      decision = await personDecisionOf(policy, { principal });
    } catch {
      // whatever the policy throws is answered as one fault, so it never chooses the response
      request.log.warn({ event: 'identity.capability_check_failed' }, 'what the person may do could not be read; the request is not run');
      throw new AppError('INTERNAL_ERROR');
    }
    if (decision.allowed && decision.capabilities.includes(capability.needs)) return;
    const about = await Promise.resolve()
      .then(() => capability.about?.(request))
      .catch(() => undefined);
    // the event carries no source data and the refusal releases nothing, so it does not wait on the store
    await audit
      .record({
        actorId: principal.id,
        actorRole: principal.role,
        action: capability.auditAction ?? DEFAULT_REFUSAL_ACTION,
        result: 'denied',
        traceId: request.id,
        ...(about?.sourceId === undefined ? {} : { sourceId: about.sourceId }),
        ...(about?.investigationId === undefined ? {} : { investigationId: about.investigationId }),
        ...(about?.detail === undefined ? {} : { detail: about.detail }),
      })
      .catch(() => undefined);
    throw new AppError('ACCESS_DENIED', capability.refusal === undefined ? undefined : { reason: capability.refusal });
  });
}
