import { createHash } from 'node:crypto';
import { ADMIN_LIMITS_HISTORY_PAGE, adminLimitKeys, adminLimitsQuerySchema, adminLimitsResponseSchema, adminLimitsWriteRequestSchema, adminLimitsWriteResponseSchema, type AdminLimitVersion, type AuditSink, type ProfileExtension, type SavedLimitsVersion } from '@neburyx/contracts';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import { requireAdministrator } from '../investigations/oversight-list.js';
import type { SourceAccess } from '../investigations/source-access.js';
import { resolvedLimits } from '../mapping/limits.js';
import type { MappingModel } from '../mapping/model.js';
import type { Principal, Seams } from '../seams/seams.js';
import { ADMIN_LIMITS_UPDATE_ACTION, saveLimits } from './admin-limits-save.js';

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
  readonly cursors: CursorCodec;
  readonly savedLimits: ProfileExtension['sourceLimits'];
  /** The trail a save is recorded in, through the save's own transaction. */
  readonly changeAudit: AuditSink;
  /** Looks at the person again, as the last thing before a save is kept. */
  readonly beforeWriteOf: (request: FastifyRequest) => () => Promise<void>;
}

/** Each shown version against the one before it. `found` holds one version more than is shown, where there is one. */
function changesOf(found: readonly SavedLimitsVersion[]): AdminLimitVersion[] {
  return found.slice(0, ADMIN_LIMITS_HISTORY_PAGE).map(({ version, updatedBy, updatedAt, values }, index) => {
    const before = found[index + 1]?.values;
    const changed = adminLimitKeys.filter((key) => before === undefined || before[key] !== values[key]);
    return { version, updatedBy, updatedAt, changes: changed.map((key) => ({ key, from: before?.[key] ?? null, to: values[key] })) };
  });
}

export function registerAdminLimits(app: FastifyInstance, deps: AdminLimitsDeps): void {
  const administratorOf = async (request: FastifyRequest): Promise<Principal> => {
    const principal = deps.principalOf(request);
    const action = 'access.denied';
    if (!deps.signsIn || principal.grantsVersion === undefined) {
      await deps.seams.audit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId: request.id }).catch(() => undefined);
      throw new AppError('ACCESS_DENIED');
    }
    await requireAdministrator({ policy: deps.seams.policy, refusalAudit: deps.seams.audit, logger: deps.logger }, { principal, traceId: request.id, action });
    return principal;
  };

  app.get(ADMIN_LIMITS_PATH, { exposeHeadRoute: false, config: { permission: 'principal' } }, async (request) => {
    const principal = await administratorOf(request);
    const query = adminLimitsQuerySchema.safeParse(request.query);
    if (!query.success) throw new AppError('INVALID_REQUEST');
    const { sourceId, cursor } = query.data;
    await deps.access.requireView({ traceId: request.id, principal, sourceId, auditAction: ADMIN_LIMITS_AUDIT_ACTION });
    const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
    if (source === undefined) throw new AppError('NOT_FOUND');
    const binding: CursorBinding = {
      source: sourceId,
      principal: principal.id,
      policyVersion: `${principal.role}.g${principal.grantsVersion}`,
      filterHash: createHash('sha256').update(sourceId).digest('hex'),
      sort: 'version',
      target: ADMIN_LIMITS_PATH,
      targetVersion: '1',
    };
    const before = cursor === undefined ? undefined : deps.cursors.verify(cursor, binding)['before'];
    if (before !== undefined && (typeof before !== 'number' || !Number.isSafeInteger(before))) throw new AppError('CURSOR_INVALIDATED');
    const unreadable = (): void => deps.logger.warn({ event: 'admin.saved_limits_unavailable', traceId: request.id }, 'saved source limits are unavailable');
    const store = deps.savedLimits?.();
    const fromStore = async <T>(read: () => Promise<T>): Promise<T> => {
      try {
        return await read();
      } catch {
        unreadable();
        throw new AppError('INTERNAL_ERROR');
      }
    };
    if (deps.savedLimits !== undefined && store === undefined) {
      unreadable();
      throw new AppError('INTERNAL_ERROR');
    }
    const found = store === undefined ? [] : await fromStore(() => store.versions(sourceId, { limit: ADMIN_LIMITS_HISTORY_PAGE + 1, before }));
    // on the first page the newest row is the one in force, so a save between two reads cannot make the values and the history disagree
    const current = cursor === undefined || store === undefined ? found[0] : (await fromStore(() => store.current([sourceId]))).get(sourceId);
    const items = changesOf(found);
    const last = items.at(-1);
    const history = { items, nextCursor: found.length > ADMIN_LIMITS_HISTORY_PAGE && last !== undefined ? deps.cursors.mint(binding, { before: last.version }) : null };
    const answer = adminLimitsResponseSchema.parse({ sourceId, version: current?.version ?? 0, limits: resolvedLimits(source, current), history });
    await recordDelivery(deps.durableAudit, { actorId: principal.id, actorRole: principal.role, action: ADMIN_LIMITS_AUDIT_ACTION, result: 'success', sourceId, traceId: request.id }, deps.logger);
    return answer;
  });

  app.put(ADMIN_LIMITS_PATH, { config: { permission: 'principal' } }, async (request) => {
    const principal = await administratorOf(request);
    const body = adminLimitsWriteRequestSchema.safeParse(request.body);
    if (Object.keys(request.query as object).length > 0 || !body.success) throw new AppError('INVALID_REQUEST');
    const { sourceId } = body.data;
    await deps.access.requireView({ traceId: request.id, principal, sourceId, auditAction: ADMIN_LIMITS_UPDATE_ACTION });
    const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
    if (source === undefined) throw new AppError('NOT_FOUND');
    const store = deps.savedLimits?.();
    if (store === undefined) {
      deps.logger.warn({ event: 'admin.saved_limits_unavailable', traceId: request.id }, 'saved source limits are unavailable');
      throw new AppError('INTERNAL_ERROR');
    }
    return adminLimitsWriteResponseSchema.parse(await saveLimits({ store, source, principal, traceId: request.id, request: body.data, changeAudit: deps.changeAudit, look: deps.beforeWriteOf(request) }));
  });
}
