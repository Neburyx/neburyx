import { createPatternStore, type PatternStore } from './db/patterns-repository.js';
import { createPreferenceStore, type PreferenceStore } from './db/preferences-repository.js';
import { countTrail, listTrailChoices, listTrailEvents, listTrailMonths, liveInvestigations, type AuditViewStore } from './db/audit-view-repository.js';
import { createSettingsStore, type SettingsStore } from './db/settings-repository.js';
import { createThreadRemovalStore, type ThreadRemovalStore, type AssistantChatPresence } from './db/thread-removal-repository.js';
import { createLookupApprovalStore, type LookupApprovalStore } from './db/lookup-approvals-repository.js';
import type { AuditRetention, IdentityMode, ReadyChecks } from '@neburyx/contracts';
import { createPool } from './db/pool.js';
import { createAddressCache, type AddressCache } from './db/lookup.js';
import { ensureAuditPartition } from './db/audit-partitions-repository.js';
import { purgeExpiredPatternHistory } from './db/pattern-history-repository.js';
import { checkMigrations, pingDatabase, probeAuditRetention, probeAuditStoreState, UNKNOWN_AUDIT_RETENTION } from './db/readiness-repository.js';
import { migrationFileNames } from './migrate/provider.js';
import { probeStepMs, READINESS_LIMIT_MS, runReadiness, type ReadinessReport } from './health/readiness.js';
import { readIdentity, seedFirstStart } from './db/identity-repository.js';
import { readRecordedTypeRulesIfMade, readRecordOfSourcesIfMade, type RecordCondition, type RecordOfSources } from './db/type-rules-repository.js';
import { createExportStore, type ExportStore } from './db/exports-repository.js';
import { changeInvestigationStatus, createInvestigation, deleteInvestigation, purgeExpiredInvestigations, restoreInvestigation, findReusableInvestigation, readDeletedInvestigation, readForOversight, readInvestigation, readOversightTarget, readInvestigationSourceId, readLibrary, renameInvestigation, saveDraft, appendAiNotes, readAiNotes, readSaveBasis, type InvestigationStore } from './db/investigations-repository.js';
import { listOwnedViews, type OwnedViewStore } from './db/views-list-repository.js';
import { deleteNamedView, listNamedViews, renameNamedView, readNamedViewDocuments, restoreNamedView, saveNamedView, type ViewStore } from './db/views-repository.js';
import { referenceKeyOf } from './db/reference-key-repository.js';
import type { SourceHashes } from './source-state/decide.js';
import { applyPingState, hasActiveSource, latestChecksFor, latestQualifyingChecks, markSourceUnchecked, recordSourceCheck, type CheckedSource, type PingStateChange, type QualifyingCheck, type SourceCheck } from './db/source-checks-repository.js';
import { listSourceRows, syncSources, type SourceRow } from './db/sources-repository.js';
import { rebindSource, type BeforeRebindCommit, type RebindOutcome } from './db/source-rebind-repository.js';
import type { SourceModel } from './mapping/model.js';
import { isConnectionError } from './database-errors.js';
import { toStartError } from './identity/errors.js';
import type { EffectiveRules } from './mapping/type-rules.js';
import type { Deployment } from './identity/identity.js';
import type { Principal } from './seams/seams.js';

export interface AppStore extends InvestigationStore, ViewStore, OwnedViewStore, ExportStore, PatternStore, PreferenceStore, LookupApprovalStore, AuditViewStore, SettingsStore, ThreadRemovalStore, AssistantChatPresence {
  /**
   * Writes the first rows with this identity mode, and refuses a database that stores another one. This write and the ones below that take a `condition` ask it of the recorded type rules
   * in their own transaction, and write nothing where it throws.
   */
  initialize(identityMode?: IdentityMode, condition?: RecordCondition): Promise<void>;
  deployment(): Promise<Deployment>;
  /** The one person of the Community default; read once, as nothing changes it while the process runs. */
  localPrincipal(): Promise<Principal>;
  /** The type rules last recorded for each of `sourceIds`, or `undefined` where the database has no table of them yet; it writes nothing. */
  recordedTypeRules(sourceIds: readonly string[]): Promise<EffectiveRules | undefined>;
  /** As `recordedTypeRules`, where a row that cannot be read names its own source and fails no other. */
  recordOfSources(sourceIds: readonly string[]): Promise<RecordOfSources | undefined>;
  syncSources(sources: readonly SourceModel[], condition?: RecordCondition): Promise<readonly string[]>;
  /** The sources in the mapping; `ids` reads those only, their stored checks included. */
  listSources(ids?: readonly string[]): Promise<readonly SourceRow[]>;
  hasActiveSource(sourceId: string): Promise<boolean>;
  recordSourceCheck(check: SourceCheck, beforeWrite?: () => Promise<void>, condition?: RecordCondition): Promise<void>;
  markSourceUnchecked(sourceId: string, reason: string, source: SourceHashes, condition?: RecordCondition): Promise<void>;
  latestQualifyingChecks(sources: readonly CheckedSource[], since: string, onUnreadable?: (sourceId: string, checkedAt: string) => void): Promise<QualifyingCheck[]>;
  latestChecksFor(sources: readonly CheckedSource[], onUnreadable?: (sourceId: string, checkedAt: string) => void): Promise<QualifyingCheck[]>;
  applyPingState(change: PingStateChange, condition?: RecordCondition): Promise<boolean>;
  /** Confirms a source that was re-pointed on purpose: its investigations take the identity hash it has now (`neburyx source rebind`). */
  rebindSource(sourceId: string, identityHash: string, beforeCommit: BeforeRebindCommit): Promise<RebindOutcome>;
  /** `retention: false` where no month is ever removed, so the state is not read. */
  readiness(options?: { readonly retention: boolean }): Promise<ReadinessReport>;
  /** Makes the partition of the audit table for a month (`2026-12-01`), or leaves the one it has. */
  ensureAuditPartition(month: string): Promise<void>;
  purgeExpiredPatternHistory(retentionDays: number, eventId: string, traceId: string): Promise<number>;
  /** The deployment's reference key, made by the first copy that asks and the same for every copy. */
  referenceKey(): Promise<Buffer>;
  close(): Promise<void>;
}

export const STORE_STATEMENT_TIMEOUT_MS = 10_000;
export const STORE_QUERY_TIMEOUT_MS = 15_000;

export interface AppStoreOptions {
  readonly migrationsDirectory: string;
  /** The migrations of the extension, which count for readiness only when the extension is loaded. */
  readonly previewMigrationsDirectory?: string;
  /** Told once each time the migrations are found pending after being found applied (or never checked), so that the cause can be logged without a line for every probe. */
  readonly onMigrationsPending?: () => void;
  readonly connectionTimeoutMs?: number;
  /** How long `readiness()` waits; absent, the default. */
  readonly readinessLimitMs?: number;
  /** Shared by the store's pools; absent, the store makes its own. */
  readonly addresses?: AddressCache;
}

/** Calls `onPending` when the outcome turns to `pending` and not again until it has been something else; the outcome is returned as it came. */
export function pendingReporter(onPending: (() => void) | undefined): (outcome: ReadyChecks['migrations']) => ReadyChecks['migrations'] {
  let reported = false;
  return (outcome) => {
    if (outcome !== 'pending') reported = false;
    else if (!reported) {
      reported = true;
      onPending?.();
    }
    return outcome;
  };
}

export function createAppStore(url: string, onConnectionError: () => void, options: AppStoreOptions): AppStore {
  const addresses = options.addresses ?? createAddressCache();
  const pool = createPool(url, onConnectionError, {
    addresses,
    statementTimeoutMs: STORE_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: STORE_QUERY_TIMEOUT_MS,
    ...(options.connectionTimeoutMs === undefined ? {} : { connectionTimeoutMs: options.connectionTimeoutMs }),
  });
  const readinessLimitMs = options.readinessLimitMs ?? READINESS_LIMIT_MS;
  const probeStep = probeStepMs(readinessLimitMs);
  const probes = createPool(url, onConnectionError, { addresses, max: 2, connectionTimeoutMs: probeStep, statementTimeoutMs: probeStep, queryTimeoutMs: probeStep });

  const reportPending = pendingReporter(options.onMigrationsPending);

  // one read at a time, so a stalled one leaves the other probe connection to the checks
  let retentionRead: Promise<AuditRetention> | undefined;
  const sharedRetention = (): Promise<AuditRetention> =>
    (retentionRead ??= probeAuditRetention(probes).finally(() => {
      retentionRead = undefined;
    }));

  let local: Principal | undefined;
  async function localPrincipal(): Promise<Principal> {
    local ??= (await readIdentity(pool)).principal;
    return local;
  }

  async function shippedMigrations(): Promise<ReadyChecks['migrations']> {
    return reportPending(await migrationsOutcome());
  }

  async function migrationsOutcome(): Promise<ReadyChecks['migrations']> {
    const shipped = await migrationFileNames(options.migrationsDirectory).catch(() => undefined);
    if (shipped === undefined) return 'unknown';
    if (options.previewMigrationsDirectory === undefined) return checkMigrations(probes, shipped);
    const shippedPreview = await migrationFileNames(options.previewMigrationsDirectory).catch(() => undefined);
    return shippedPreview === undefined ? 'unknown' : checkMigrations(probes, shipped, shippedPreview);
  }

  return {
    async initialize(identityMode = 'none', condition): Promise<void> {
      try {
        await seedFirstStart(pool, identityMode, condition);
        await localPrincipal();
      } catch (error) {
        throw toStartError(error);
      }
    },
    deployment: async () => {
      const { edition, identityMode } = await readIdentity(pool);
      return { edition, identityMode };
    },
    localPrincipal,
    recordOfSources: (sourceIds) => readRecordOfSourcesIfMade(pool, sourceIds),
    recordedTypeRules: async (sourceIds) => {
      try {
        return await readRecordedTypeRulesIfMade(pool, sourceIds);
      } catch (error) {
        // only an unreachable database is renamed: what else fails keeps its code, for the start to say
        throw isConnectionError(error) ? toStartError(error) : error;
      }
    },
    syncSources: (sources, condition) => syncSources(pool, sources, condition),
    listSources: (ids) => listSourceRows(pool, ids),
    hasActiveSource: (sourceId) => hasActiveSource(pool, sourceId),
    recordSourceCheck: (check, beforeWrite, condition) => recordSourceCheck(pool, check, beforeWrite, condition),
    markSourceUnchecked: (sourceId, reason, source, condition) => markSourceUnchecked(pool, sourceId, reason, source, condition),
    latestQualifyingChecks: (sources, since, onUnreadable) => latestQualifyingChecks(pool, sources, since, onUnreadable),
    latestChecksFor: (sources, onUnreadable) => latestChecksFor(pool, sources, onUnreadable),
    referenceKey: () => referenceKeyOf(pool),
    applyPingState: (change, condition) => applyPingState(pool, change, condition),
    rebindSource: (sourceId, identityHash, beforeCommit) => rebindSource(pool, sourceId, identityHash, beforeCommit),
    createInvestigation: (input) => createInvestigation(pool, input),
    findReusableInvestigation: (query) => findReusableInvestigation(pool, query),
    ...createExportStore(pool),
    ...createPatternStore(pool),
    ...createPreferenceStore(pool),
    ...createSettingsStore(pool),
    ...createThreadRemovalStore(pool),
    ...createLookupApprovalStore(pool),
    listTrailEvents: (query) => listTrailEvents(pool, query),
    liveInvestigations: (ids) => liveInvestigations(pool, ids),
    listTrailChoices: (range, limit) => listTrailChoices(pool, range, limit),
    countTrail: (query) => countTrail(pool, query),
    listTrailMonths: (query) => listTrailMonths(pool, query),
    readInvestigation: (id, ownerId, alikeFor) => readInvestigation(pool, id, ownerId, alikeFor),
    readOversightTarget: (id) => readOversightTarget(pool, id),
    readForOversight: (id) => readForOversight(pool, id),
    readDeletedInvestigation: (id, ownerId, alikeFor) => readDeletedInvestigation(pool, id, ownerId, alikeFor),
    readInvestigationSourceId: (id, ownerId) => readInvestigationSourceId(pool, id, ownerId),
    saveDraft: (write) => saveDraft(pool, write),
    appendAiNotes: (write) => appendAiNotes(pool, write),
    readAiNotes: (investigationId, ownerId, shownAlike) => readAiNotes(pool, investigationId, ownerId, shownAlike),
    readSaveBasis: (investigationId, ownerId) => readSaveBasis(pool, investigationId, ownerId),
    renameInvestigation: (change) => renameInvestigation(pool, change),
    changeInvestigationStatus: (change) => changeInvestigationStatus(pool, change),
    saveNamedView: (save) => saveNamedView(pool, save),
    listNamedViews: (query) => listNamedViews(pool, query),
    listOwnedViews: (query) => listOwnedViews(pool, query),
    renameNamedView: (rename) => renameNamedView(pool, rename),
    deleteNamedView: (deletion) => deleteNamedView(pool, deletion),
    purgeExpiredInvestigations: (beforeDelete) => purgeExpiredInvestigations(pool, beforeDelete),
    deleteInvestigation: (change) => deleteInvestigation(pool, change),
    restoreInvestigation: (change) => restoreInvestigation(pool, change),
    restoreNamedView: (restore) => restoreNamedView(pool, restore),
    readNamedViewDocuments: (investigationId, viewId, ownerId) => readNamedViewDocuments(pool, investigationId, viewId, ownerId),
    readLibrary: (read) => readLibrary(pool, read),
    ensureAuditPartition: (month) => ensureAuditPartition(pool, month),
    purgeExpiredPatternHistory: (retentionDays, eventId, traceId) => purgeExpiredPatternHistory(pool, retentionDays, eventId, traceId),
    readiness: ({ retention } = { retention: true }) =>
      runReadiness(
        { ping: () => pingDatabase(probes), migrations: shippedMigrations, auditStore: () => probeAuditStoreState(probes), auditRetention: retention ? sharedRetention : () => Promise.resolve(UNKNOWN_AUDIT_RETENTION) },
        readinessLimitMs,
      ),
    async close(): Promise<void> {
      await Promise.all([pool.end(), probes.end()]);
    },
  };
}
