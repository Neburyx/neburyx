import { randomUUID } from 'node:crypto';
import { ADMIN_AUDIT_EXPORT_MAX_EVENTS, TransactionNotCommittedError, type AdminAuditExportRequest, type ExportRecord } from '@neburyx/contracts';
import type { AuditViewStore } from '../db/audit-view-repository.js';
import type { ExportStore } from '../db/exports-repository.js';
import { AppError, RulesRefusal } from '../errors.js';
import { removeReleasedFile } from '../exports/released-file.js';
import type { ExportFileStore } from '../exports/store.js';
import { sourceDecisionOf } from '../identity/source-decision.js';
import { policyAnswer } from '../registry/readable-sources.js';
import type { Principal } from '../seams/seams.js';
import { auditEventOf, auditRangeOf, auditScopeOf, seenUnder, type AuditViewDeps } from './admin-view.js';
import { auditCsvOf } from './export-file.js';

const AUDIT_EXPORT_CREATE_AUDIT_ACTION = 'audit.export.create';

export interface AuditExportDeps extends Pick<AuditViewDeps, 'mapping' | 'policy' | 'declaredTypesOf' | 'logger' | 'clock'> {
  readonly store: AuditViewStore & Pick<ExportStore, 'insertExport' | 'completeExport' | 'failExport' | 'readExport' | 'queueFileCleanup' | 'forgetFileCleanup'>;
  readonly files: ExportFileStore;
  /** The privileged writer: the event is inserted with the completion of the export. */
  readonly audit: AuditViewDeps['audit'];
  readonly retentionDays: number;
}

export interface AuditExportCall {
  readonly principal: Principal;
  readonly traceId: string;
  readonly request: AdminAuditExportRequest;
  /** Refuses the request where the person is no longer who the file was read for. */
  readonly confirm: () => Promise<void>;
}

/** What decided which events went into a file: the person, the sources they could read and what was hidden or masked in each. A file is handed out only while this is unchanged. */
async function auditMarkOf(deps: Pick<AuditViewDeps, 'mapping' | 'policy' | 'declaredTypesOf'>, principal: Principal) {
  const scope = await auditScopeOf(deps, principal);
  const sources = await Promise.all(
    scope.sourceIds.map(async (sourceId) => {
      const decision = await sourceDecisionOf(deps.policy, { principal, sourceId }, deps.declaredTypesOf).catch((error: unknown) => {
        // a source this process may not serve by its rules has no decision to mark
        if (error instanceof RulesRefusal) return undefined;
        throw error;
      });
      return decision?.allowed === true
        ? [sourceId, decision.policyVersion, [...decision.restrictedEntityTypes].sort(), [...decision.restrictedRelationshipTypes].sort(), decision.maskSensitive]
        : [sourceId];
    }),
  );
  return { scope, mark: JSON.stringify([principal.id, principal.role, principal.grantsVersion, sources, [...scope.restricted].sort()]) };
}

const filenameOf = (at: Date): string => `neburyx-audit-${at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}.csv`;

export function createAuditExport(deps: AuditExportDeps): (call: AuditExportCall) => Promise<ExportRecord> {
  const markNow = (principal: Principal) => policyAnswer(() => auditMarkOf(deps, principal));

  /** The events of the request as the person may see them now, with what of them a later download has to find unchanged. */
  async function read({ principal, request }: AuditExportCall) {
    const range = auditRangeOf(request.from, request.to, deps.clock());
    const { scope, mark } = await markNow(principal);
    const { actorId, action, result } = request;
    // one statement, so what is counted is what is written; one more than a file holds says that there are too many
    const rows = await deps.store.listTrailEvents({ ...seenUnder(scope), since: range.since, before: range.before, actorId, action, result, after: undefined, limit: ADMIN_AUDIT_EXPORT_MAX_EVENTS + 1 });
    if (rows.length > ADMIN_AUDIT_EXPORT_MAX_EVENTS) throw new AppError('INVALID_REQUEST', { reason: 'export-too-large', maxEvents: ADMIN_AUDIT_EXPORT_MAX_EVENTS });
    const investigations = [...new Map(rows.flatMap((row) => row.investigations).map((each) => [each.id, each])).values()];
    const events = rows.map((row) => auditEventOf(deps.mapping, row, scope));
    return { range, mark, investigations, events };
  }

  /** Refuses where the person's scope, or an investigation the file names events of, is no longer as it was read. */
  async function stillSo(call: AuditExportCall, held: { readonly mark: string; readonly investigations: readonly { readonly id: string; readonly sourceId: string }[] }): Promise<void> {
    await call.confirm();
    const live = new Map((await deps.store.liveInvestigations(held.investigations.map(({ id }) => id))).map((each) => [each.id, each.sourceId]));
    if ((await markNow(call.principal)).mark !== held.mark || held.investigations.some(({ id, sourceId }) => live.get(id) !== sourceId)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
  }

  /** For a row that never came to name its file. */
  async function discard(id: string, storageKey: string | null): Promise<void> {
    await deps.store.failExport(id, 'EXPORT_FAILED', 'pending').catch(() => undefined);
    if (storageKey === null) return;
    await deps.store.queueFileCleanup(storageKey).catch(() => undefined);
    await removeReleasedFile(deps.files, deps.store, storageKey).catch(() => undefined);
  }

  return async (call) => {
    const { principal, traceId, request } = call;
    const { range, mark, investigations, events } = await read(call);
    const exportedAt = new Date(deps.clock());
    const actor = request.actorId === undefined ? undefined : (events.find((event) => event.actor.id === request.actorId)?.actor.name ?? request.actorId);
    const bytes = auditCsvOf({ exportedBy: principal.displayName, exportedAt, from: range.from, to: range.to, actor, filters: request }, events);
    const id = randomUUID();
    await deps.store.insertExport({ id, investigationId: null, requestedBy: principal.id, policyVersion: `${principal.role}.g${principal.grantsVersion}`, sourceIdentityHash: null, kind: 'audit-csv', format: 'csv', retentionDays: deps.retentionDays });
    let storageKey: string | null = null;
    let committing = false;
    try {
      const written = await deps.files.write(id, bytes);
      storageKey = written.storageKey;
      await deps.store.completeExport(id, { filename: filenameOf(exportedAt), storageKey: written.storageKey, sizeBytes: written.sizeBytes, sha256: written.sha256, masked: false, maskedFieldCount: 0, heldReferences: { entities: [], relationships: [], auditExport: { mark, investigations } } }, async (transaction) => {
        const { actorId, action, result } = request;
        try {
          await deps.audit.record({ actorId: principal.id, actorRole: principal.role, action: AUDIT_EXPORT_CREATE_AUDIT_ACTION, result: 'success', traceId, detail: { export: { format: 'csv', kind: 'audit-csv', from: range.from, to: range.to, ...(actorId === undefined ? {} : { actorId }), ...(action === undefined ? {} : { action }), ...(result === undefined ? {} : { result }), rows: events.length } } }, { transaction });
        } catch {
          deps.logger.warn({ event: 'export.audit_failed', action: AUDIT_EXPORT_CREATE_AUDIT_ACTION }, 'export audit write failed');
          throw new AppError('AUDIT_UNAVAILABLE');
        }
        // after the event, which can take long, and before the commit
        await stillSo(call, { mark, investigations });
        committing = true;
      });
    } catch (error) {
      // once the COMMIT is sent, only an answer of ROLLBACK says nothing was stored; otherwise the row may be ready, so it and its file stay
      if (committing && !(error instanceof TransactionNotCommittedError && error.rolledBack)) deps.logger.warn({ event: 'export.commit_unknown' }, 'whether the export was stored is not known');
      else await discard(id, storageKey);
      if (error instanceof AppError) throw error;
      throw new AppError('EXPORT_FAILED');
    }
    const done = (await deps.store.readExport(id, principal.id))?.row;
    if (done?.status !== 'ready') throw new AppError('EXPORT_FAILED');
    return { id, status: 'ready', format: 'csv', filename: done.filename, sizeBytes: done.sizeBytes, createdAt: done.createdAt, expiresAt: done.expiresAt };
  };
}
