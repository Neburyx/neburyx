import { adminLimitsQuerySchema, adminLimitsResponseSchema, type AuditSink } from '@neburyx/contracts';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import { requireAdministrator } from '../investigations/oversight-list.js';
import type { SourceAccess } from '../investigations/source-access.js';
import { resolvedLimits } from '../mapping/limits.js';
import type { MappingModel } from '../mapping/model.js';
import type { Principal, Seams } from '../seams/seams.js';

export const ADMIN_LIMITS_PATH = '/v1/admin/policies/limits';
const ADMIN_LIMITS_AUDIT_ACTION = 'admin.limits.read';

export interface AdminLimitsDeps {
  readonly mapping: MappingModel;
  /** Whether people sign in: with no identity mode there is no Administrator to answer. */
  readonly signsIn: boolean;
  readonly seams: Pick<Seams, 'policy' | 'audit'>;
  readonly access: SourceAccess;
  readonly durableAudit: AuditSink;
  readonly principalOf: (request: FastifyRequest) => Principal;
  readonly logger: Pick<FastifyBaseLogger, 'warn'>;
}

export function registerAdminLimits(app: FastifyInstance, deps: AdminLimitsDeps): void {
  app.get(ADMIN_LIMITS_PATH, { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = deps.principalOf(request);
    const action = 'access.denied';
    if (!deps.signsIn || principal.grantsVersion === undefined) {
      await deps.seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: deps.seams.policy, refusalAudit: deps.seams.audit, logger: deps.logger }, { principal, traceId: request.id, action });
    const query = adminLimitsQuerySchema.safeParse(request.query);
    if (!query.success) throw new AppError('INVALID_REQUEST');
    const { sourceId } = query.data;
    await deps.access.requireView({ traceId: request.id, principal, sourceId, auditAction: ADMIN_LIMITS_AUDIT_ACTION });
    const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
    if (source === undefined) throw new AppError('NOT_FOUND');
    const answer = adminLimitsResponseSchema.parse({ sourceId, version: 0, limits: resolvedLimits(source) });
    await recordDelivery(deps.durableAudit, { actorId: principal.id, actorRole: principal.role, action: ADMIN_LIMITS_AUDIT_ACTION, result: 'success', sourceId, traceId: request.id }, deps.logger);
    return answer;
  });
}
