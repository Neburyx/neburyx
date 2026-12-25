import type { AuditEvent, AuditSink, AuditTransaction } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';

const RESTORE_AUDIT_ACTION = 'investigation.view.restore';

export interface ViewCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly investigationId: string;
  readonly viewId: string;
}

/** The ids of what was done to a named view; never its name, its note or anything it holds. */
export const viewEvent = (action: string, call: ViewCall): AuditEvent => ({
  actorId: call.principal.id,
  actorRole: call.principal.role,
  action,
  result: 'success',
  sourceId: call.sourceId,
  investigationId: call.investigationId,
  resourceType: 'view',
  resourceRef: call.viewId,
  traceId: call.traceId,
});

/** Writes the event of a restore through the restore's own transaction, so a restore that cannot be recorded changes nothing and answers `AUDIT_UNAVAILABLE`. Only that refusal does: a failure of the change itself stays an internal error. */
export const recordViewRestore = (audit: AuditSink, call: ViewCall, transaction: AuditTransaction): Promise<void> =>
  audit.record(viewEvent(RESTORE_AUDIT_ACTION, call), { transaction }).catch(() => {
    throw new AppError('AUDIT_UNAVAILABLE');
  });
