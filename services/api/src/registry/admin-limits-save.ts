import { adminLimitKeys, type AdminLimitChange, type AdminLimitKey, type AdminLimitsWriteRequest, type AdminLimitsWriteResponse, type AuditSink, type SavedLimits, type SourceLimitsStore } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { resolvedLimits } from '../mapping/limits.js';
import type { SourceModel } from '../mapping/model.js';
import type { Principal } from '../seams/seams.js';

export const ADMIN_LIMITS_UPDATE_ACTION = 'admin.limits.update';
/** The most a column of the store holds; a threshold the file sets higher is kept as this. */
const STORED_MOST = 2147483647;

const valuesOf = (source: SourceModel, saved?: SavedLimits): Record<AdminLimitKey, number> =>
  Object.fromEntries(resolvedLimits(source, saved).map(({ key, value }) => [key, Math.min(value, STORED_MOST)])) as Record<AdminLimitKey, number>;

/** Only what was submitted is held to the ceilings: a value already stored above a ceiling lowered since stays as it is. Of each person and of the source, what would be in force is held together. */
function refusedValues(source: SourceModel, submitted: AdminLimitsWriteRequest['limits'], values: Record<AdminLimitKey, number>): boolean {
  const inForce = resolvedLimits(source, { version: 1, values });
  const above = inForce.some(({ key, productCeiling, mappingCeiling }) => (submitted[key] ?? 0) > Math.min(productCeiling ?? Infinity, mappingCeiling ?? Infinity));
  const value = new Map(inForce.map((limit) => [limit.key, limit.value]));
  return above || (value.get('userConcurrency') ?? 0) > (value.get('sourceConcurrency') ?? 0);
}

export interface LimitsSave {
  readonly store: SourceLimitsStore;
  readonly source: SourceModel;
  readonly principal: Principal;
  readonly traceId: string;
  readonly request: AdminLimitsWriteRequest;
  readonly changeAudit: AuditSink;
  /** Looks at the person again, as the last thing before the version is kept. */
  readonly look: () => Promise<void>;
}

export async function saveLimits({ store, source, principal, traceId, request, changeAudit, look }: LimitsSave): Promise<AdminLimitsWriteResponse> {
  const { sourceId, limits, expectedVersion } = request;
  let changes: AdminLimitChange[] = [];
  const saved = await store.save({
    sourceId,
    expectedVersion,
    userId: principal.id,
    next(current) {
      const before = current?.values ?? valuesOf(source);
      const values = { ...before, ...limits } as Record<AdminLimitKey, number>;
      if (refusedValues(source, limits, values)) throw new AppError('INVALID_REQUEST');
      changes = adminLimitKeys.filter((key) => values[key] !== before[key]).map((key) => ({ key, from: before[key], to: values[key] }));
      return changes.length === 0 ? undefined : values;
    },
    async beforeCommit(transaction) {
      // the person first: a refusal records its own event, which would wait for this one's transaction
      await look();
      const event = { actorId: principal.id, actorRole: principal.role, action: ADMIN_LIMITS_UPDATE_ACTION, result: 'success', sourceId, traceId, detail: { limitsChange: { version: expectedVersion + 1, changes } } } as const;
      await changeAudit.record(event, { transaction }).catch(() => {
        throw new AppError('AUDIT_UNAVAILABLE');
      });
    },
  });
  if (saved.outcome === 'stale') throw new AppError('CONFLICT');
  return { sourceId, version: saved.version };
}
