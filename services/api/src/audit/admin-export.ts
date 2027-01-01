import { randomUUID } from 'node:crypto';
import { ACTION_NAMES, ADMIN_AUDIT_EXPORT_MAX_EVENTS, exportRecordSchema, TransactionNotCommittedError, type AdminAuditExportRequest, type AuditSink, type ExportRecord } from '@neburyx/contracts';
import type { AuditViewStore } from '../db/audit-view-repository.js';
import type { ExportStore } from '../db/exports-repository.js';
import { AppError, RulesRefusal } from '../errors.js';
import { removeReleasedFile } from '../exports/released-file.js';
import type { ExportFileStore } from '../exports/store.js';
import { sourceDecisionOf } from '../identity/source-decision.js';
import { policyAnswer } from '../registry/readable-sources.js';
import type { Principal } from '../seams/seams.js';
import { auditEventOf, auditRangeOf, auditScopeOf, seenUnder, type AuditViewDeps } from './admin-view.js';
import { recordDelivery, REPLAY_AUDIT_ACTION, replayRefusal } from './delivery.js';
import { auditCsvOf } from './export-file.js';

const AUDIT_EXPORT_CREATE_AUDIT_ACTION = 'audit.export.create';

export interface AuditExportDeps extends Pick<AuditViewDeps, 'mapping' | 'policy' | 'declaredTypesOf' | 'logger' | 'clock'> {
  readonly store: AuditViewStore & Pick<ExportStore, 'insertExport' | 'completeExport' | 'failExport' | 'readExport' | 'queueFileCleanup' | 'forgetFileCleanup' | 'startIdempotent' | 'finishIdempotent' | 'forgetIdempotent'>;
  readonly files: ExportFileStore;
  /** The privileged writer: the event is inserted with the completion of the export. */
  readonly audit: AuditViewDeps['audit'];
  /** The durable writer of reads: the event of a repeated answer. */
  readonly delivery: AuditSink;
  /** The writer of a refused repeat. */
  readonly refusals: AuditSink;
  readonly retentionDays: () => Promise<number>;
}

export interface AuditExportCall {
  readonly principal: Principal;
  readonly traceId: string;
  readonly request: AdminAuditExportRequest;
  readonly key: string;
  /** Of the request as it was sent, so the same key with another request is told apart. */
  readonly fingerprint: string;
  /** Refuses the request where the person is no longer who the file was read for. */
  readonly confirm: () => Promise<void>;
}

type MarkDeps = Pick<AuditViewDeps, 'mapping' | 'policy' | 'declaredTypesOf'>;

/** What a file was made under, beside the file: the mark of the person's scope and the investigations its events point to. */
interface HeldScope {
  readonly mark: string;
  readonly investigations: readonly { readonly id: string; readonly sourceId: string }[];
}

/**
 * What decided which events went into a file: the person, the sources they could read and what was hidden or masked in each. A file is handed out only while this is unchanged.
 * `unsure` is true where this process may not serve a source by its rules, so what the person may see of it is not known.
 */
async function markedScope(deps: MarkDeps, principal: Principal) {
  const scope = await auditScopeOf(deps, principal);
  let unsure = false;
  const sources = await Promise.all(
    scope.sourceIds.map(async (sourceId) => {
      const decision = await sourceDecisionOf(deps.policy, { principal, sourceId }, deps.declaredTypesOf).catch((error: unknown) => {
        if (error instanceof RulesRefusal) return undefined;
        throw error;
      });
      if (decision === undefined) unsure = true;
      return decision?.allowed === true
        ? [sourceId, decision.policyVersion, [...decision.restrictedEntityTypes].sort(), [...decision.restrictedRelationshipTypes].sort(), decision.maskSensitive]
        : [sourceId];
    }),
  );
  return { scope, unsure, mark: JSON.stringify([principal.id, principal.role, principal.grantsVersion, sources, [...scope.restricted].sort()]) };
}

const markNow = (deps: MarkDeps, principal: Principal) => policyAnswer(() => markedScope(deps, principal));

/** Whether the person may still have a file made under `held`; `unsure` where that cannot be told now. A policy or a database that does not answer rejects. */
async function stillHeld(deps: MarkDeps & { readonly store: Pick<AuditViewStore, 'liveInvestigations'> }, principal: Principal, held: HeldScope): Promise<'yes' | 'no' | 'unsure'> {
  if (principal.role !== 'administrator') return 'no';
  const live = new Map((await deps.store.liveInvestigations(held.investigations.map(({ id }) => id))).map((each) => [each.id, each.sourceId]));
  if (held.investigations.some(({ id, sourceId }) => live.get(id) !== sourceId)) return 'no';
  const now = await markNow(deps, principal);
  // two marks that could not be confirmed match each other, so doubt is looked at before the marks
  if (now.unsure) return 'unsure';
  return now.mark === held.mark ? 'yes' : 'no';
}

/** Why the download of a stored audit export would be refused now; `undefined` when it would not. */
export type AuditFileCheck = (principal: Principal, row: { readonly heldReferences: { readonly auditExport?: HeldScope } | null }) => Promise<{ readonly reason: 'access-changed'; readonly keepsFile: boolean; readonly result: 'denied' | 'refused' } | undefined>;

export function createAuditFileCheck(deps: MarkDeps & { readonly store: Pick<AuditViewStore, 'liveInvestigations'> }): AuditFileCheck {
  return async (principal, row) => {
    const held = row.heldReferences?.auditExport;
    // a row that never named a file holds no scope, and is still not for a maker who is no longer an Administrator
    const answer = principal.role !== 'administrator' ? 'no' : held === undefined ? 'unsure' : await stillHeld(deps, principal, held);
    if (answer === 'yes') return undefined;
    // in doubt nothing is handed out, and the file is kept for a later request
    return answer === 'no' ? { reason: 'access-changed', keepsFile: false, result: 'denied' } : { reason: 'access-changed', keepsFile: true, result: 'refused' };
  };
}

export interface AuditExportAnswer {
  readonly record: ExportRecord;
  readonly replayed: boolean;
}

/** The filter as the trail keeps it: the list takes any text for an action, and only the code of a known one is recorded. */
const recordedAction = (action: string): string => (Object.hasOwn(ACTION_NAMES, action) ? action : 'unrecognized');

const policyVersionOf = (principal: Principal): string => `${principal.role}.g${principal.grantsVersion}`;

const filenameOf = (at: Date): string => `neburyx-audit-${at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}.csv`;

export function createAuditExport(deps: AuditExportDeps): (call: AuditExportCall) => Promise<AuditExportAnswer> {
  /** The events of the request as the person may see them now, with what of them a later download has to find unchanged. */
  async function read({ principal, request }: AuditExportCall) {
    const range = auditRangeOf(request.from, request.to, deps.clock());
    const { scope, mark } = await markNow(deps, principal);
    const { actorId, action, result } = request;
    // one statement, so what is counted is what is written; one more than a file holds says that there are too many
    const rows = await deps.store.listTrailEvents({ ...seenUnder(scope), since: range.since, before: range.before, actorId, action, result, after: undefined, limit: ADMIN_AUDIT_EXPORT_MAX_EVENTS + 1 });
    if (rows.length > ADMIN_AUDIT_EXPORT_MAX_EVENTS) throw new AppError('INVALID_REQUEST', { reason: 'export-too-large', maxEvents: ADMIN_AUDIT_EXPORT_MAX_EVENTS });
    const investigations = [...new Map(rows.flatMap((row) => row.investigations).map((each) => [each.id, each])).values()];
    const events = rows.map((row) => auditEventOf(deps.mapping, row, scope));
    return { range, mark, investigations, events };
  }

  /** Refuses where the person's scope, or an investigation the file names events of, is no longer as it was read. */
  async function stillSo(call: AuditExportCall, held: HeldScope): Promise<void> {
    await call.confirm();
    if ((await stillHeld(deps, call.principal, held)) !== 'yes') throw new AppError('CONFLICT', { reason: 'read-access-changed' });
  }

  /** For a row that never came to name its file. */
  async function discard(id: string, storageKey: string | null): Promise<void> {
    await deps.store.failExport(id, 'EXPORT_FAILED', 'pending').catch(() => undefined);
    if (storageKey === null) return;
    await deps.store.queueFileCleanup(storageKey).catch(() => undefined);
    await removeReleasedFile(deps.files, deps.store, storageKey).catch(() => undefined);
  }

  async function make(call: AuditExportCall): Promise<ExportRecord> {
    const { principal, traceId, request } = call;
    const retentionDays = await deps.retentionDays();
    const { range, mark, investigations, events } = await read(call);
    const exportedAt = new Date(deps.clock());
    const actor = request.actorId === undefined ? undefined : (events.find((event) => event.actor.id === request.actorId)?.actor.name ?? request.actorId);
    const bytes = auditCsvOf({ exportedBy: principal.displayName, exportedAt, from: range.from, to: range.to, actor, filters: request }, events);
    const id = randomUUID();
    await deps.store.insertExport({ id, investigationId: null, requestedBy: principal.id, policyVersion: policyVersionOf(principal), sourceIdentityHash: null, kind: 'audit-csv', format: 'csv', retentionDays });
    let storageKey: string | null = null;
    let committing = false;
    try {
      const written = await deps.files.write(id, bytes);
      storageKey = written.storageKey;
      await deps.store.completeExport(id, { filename: filenameOf(exportedAt), storageKey: written.storageKey, sizeBytes: written.sizeBytes, sha256: written.sha256, masked: false, maskedFieldCount: 0, heldReferences: { entities: [], relationships: [], auditExport: { mark, investigations } } }, async (transaction) => {
        const { actorId, action, result } = request;
        try {
          await deps.audit.record({ actorId: principal.id, actorRole: principal.role, action: AUDIT_EXPORT_CREATE_AUDIT_ACTION, result: 'success', traceId, detail: { export: { format: 'csv', kind: 'audit-csv', from: range.from, to: range.to, ...(actorId === undefined ? {} : { actorId }), ...(action === undefined ? {} : { action: recordedAction(action) }), ...(result === undefined ? {} : { result }), rows: events.length } } }, { transaction });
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
  }

  /** A stored answer, authorized like a new call: the file has to be one the person could still download, and the repeat has an event of its own. */
  async function repeated(call: AuditExportCall, stored: unknown): Promise<ExportRecord> {
    const { principal, traceId } = call;
    const record = exportRecordSchema.parse(stored);
    try {
      const found = await deps.store.readExport(record.id, principal.id);
      const held = found?.row.heldReferences?.auditExport;
      if (found === undefined || held === undefined || found.expiredNow || found.row.status !== 'ready') throw new AppError('CONFLICT');
      await stillSo(call, held);
    } catch (error) {
      if (error instanceof AppError && error.code === 'CONFLICT') refuseRepeat(call);
      throw error;
    }
    await recordDelivery(deps.delivery, { actorId: principal.id, actorRole: principal.role, action: REPLAY_AUDIT_ACTION, result: 'success', resourceType: AUDIT_EXPORT_CREATE_AUDIT_ACTION, traceId }, deps.logger);
    await call.confirm();
    return record;
  }

  /** Queued and not waited for: the refusal answers the same whether or not its event can be written. */
  function refuseRepeat({ principal, traceId }: AuditExportCall): void {
    replayRefusal({ sink: deps.refusals, logger: deps.logger, route: AUDIT_EXPORT_CREATE_AUDIT_ACTION, traceId, principal, sourceId: '' })({ event: undefined, sourceConfigured: false });
  }

  // once per person and key; the export reads no source, so no source decision takes part
  return async (call) => {
    const { principal, key, fingerprint } = call;
    const policyVersion = policyVersionOf(principal);
    const started = await deps.store.startIdempotent({ userId: principal.id, key, fingerprint, policyVersion });
    if (started.outcome === 'conflict') throw new AppError('CONFLICT');
    if (started.outcome === 'replay') {
      if (started.policyVersion !== policyVersion) {
        refuseRepeat(call);
        throw new AppError('CONFLICT');
      }
      return { record: await repeated(call, started.response), replayed: true };
    }
    let record: ExportRecord;
    try {
      record = await make(call);
    } catch (error) {
      // nothing was made, or whether it was is not known: the key is free again
      await deps.store.forgetIdempotent(principal.id, key, started.claim).catch(() => undefined);
      throw error;
    }
    const keep = () => deps.store.finishIdempotent(principal.id, key, started.claim, 201, record);
    // the file is stored whatever becomes of its answer, so the key is given it twice before a repeat is left without one
    await keep().catch(keep);
    return { record, replayed: false };
  };
}
