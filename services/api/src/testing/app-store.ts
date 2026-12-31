import type { LookupApprovalEntry } from '../db/lookup-approvals-repository.js';
import { randomBytes } from 'node:crypto';
import type { AppStore } from '../app-store.js';
import { MAX_TITLE_LENGTH, layoutDocumentSchema, queryContextDocumentSchema, sourceTestReportSchema, storedAiNotesSchema, type LayoutDocument, type Preferences, type QueryContextDocument, type InvestigationSave } from '@neburyx/contracts';
import type { PingStateChange, SourceCheck } from '../db/source-checks-repository.js';
import type { SourceRow } from '../db/sources-repository.js';
import type { Identity } from '../identity/identity.js';
import { readOnlyStatusOf } from '../investigations/read-only.js';
import { planStatusChange } from '../investigations/status-change.js';
import { validatedDraft, type AlikeFor, type SaveBasis, type DeleteResult, type RestoreResult, type CreatedInvestigation, type DraftRow, type DraftWriteResult, type AiNotesAppendResult, type AiNotesReadResult, type StatusChangeResult, type TitleChangeResult, type InvestigationRow, type ListedInvestigation, type OwnedListedInvestigation, type MatchQuery, type NewDraft, type NewInvestigation, type ReusableQuery, type StoredInvestigation, type WithheldRows } from '../db/investigations-repository.js';
import { WITHHELD_TITLE } from '../investigations/restricted-view.js';
import { answeredSave, type ShownAlike } from '../investigations/shown-save.js';
import type { ViewDeleteResult, ViewListResult, ViewRenameResult, ViewRestoreResult, ViewSaveResult } from '../db/views-repository.js';
import type { SourceModel } from '../mapping/model.js';
import type { EffectiveRules } from '../mapping/type-rules.js';
import type { RecordCondition } from '../db/type-rules-repository.js';
import { memoryExports, type MemoryExports } from './memory-exports.js';
import { MAX_REPORTED_OLD_HASHES } from '../db/source-rebind-repository.js';
import { MEMORY_TRANSACTION } from './memory-transaction.js';
import { memoryPatterns, type MemoryPatternOptions, type MemoryPatterns } from './memory-patterns.js';
import { decideSourceState, type StoredCheck } from '../source-state/decide.js';
import { readinessReport } from './readiness.js';

export const LOCAL_IDENTITY: Identity = {
  principal: { id: '0192f000-0000-7000-8000-000000000001', displayName: 'Local workspace', role: 'administrator' },
  edition: 'community',
  identityMode: 'none',
};

export interface MemoryAppStoreOptions extends MemoryPatternOptions {
  readonly sources?: readonly SourceRow[];
  readonly failSources?: boolean;
  readonly inactiveSources?: readonly string[];
  readonly failRecording?: boolean;
  readonly failPingState?: boolean;
  readonly failChecks?: boolean;
  readonly failInvestigations?: boolean;
  readonly failStatusChange?: boolean;
  readonly failList?: boolean;
  /** The display name of each user by ID; a user with no entry has the local workspace's. */
  readonly userNames?: Readonly<Record<string, string>>;
  readonly failCounts?: boolean;
  /** The identity hash each source row holds, by source ID; a source with no entry holds whatever hash is asked about. */
  readonly storedIdentityHashes?: Readonly<Record<string, string>>;
  readonly failRebind?: boolean;
  readonly recordedRules?: EffectiveRules;
}

export interface MemoryNamedView {
  readonly id: string;
  readonly investigationId: string;
  readonly name: string;
  readonly nameGenerated?: boolean;
  readonly notes: string | null;
  readonly layout: LayoutDocument;
  readonly queryContext: QueryContextDocument;
  readonly aiNotes?: unknown;
  readonly contentHash: string;
  readonly mappingHash?: string;
  readonly createdAt: string;
  readonly version: number;
  readonly deletedAt?: string;
  readonly deletionNote?: string | null;
  readonly access?: unknown;
}

/** The draft of one investigation as the double keeps it, with the counts a list shows for it when a write has stored them. */
type MemoryDraft = DraftRow & { readonly investigationId: string; contentHash?: string; aiNotes?: unknown; counts?: { readonly nodeCount: number; readonly edgeCount: number; readonly countsPolicyVersion: string } };

export interface MemoryAppStore extends AppStore, Pick<MemoryPatterns, 'patternRows' | 'patternEvents' | 'deletedPatterns'> {
  readonly exports: MemoryExports;
  readonly namedViews: MemoryNamedView[];
  readonly checks: SourceCheck[];
  readonly investigations: InvestigationRow[];
  readonly drafts: MemoryDraft[];
}

function checkedDraft(draft: NewDraft): { readonly ok: true; readonly draft: NewDraft } | { readonly ok: false; readonly error: unknown } {
  try {
    return { ok: true, draft: validatedDraft(draft) };
  } catch (error) {
    return { ok: false, error };
  }
}

function reusableOf(investigations: readonly InvestigationRow[], query: ReusableQuery): InvestigationRow | undefined {
  return [...investigations]
    .reverse()
    .find((row) => row.ownerId === query.ownerId && row.sourceId === query.sourceId && row.caseRef === query.caseRef && row.startingEntityType === query.entityType && row.startingStableId === query.stableId && row.status === 'open');
}

export function memoryAppStore(): MemoryAppStore {
  return memoryStoreWith({});
}

export function memoryStoreWith(options: MemoryAppStoreOptions): MemoryAppStore {
  let rows = options.sources ?? [];
  let key: Buffer | undefined;
  const checks: SourceCheck[] = [];
  const storedChecksOf = (sourceId: string): StoredCheck[] =>
    checks
      .filter((check) => check.report.sourceId === sourceId)
      .map((check) => ({ id: check.id, checkedAt: check.report.checkedAt, identityHash: check.identityHash, configHash: check.configHash, reachedSource: check.report.server !== null, state: check.report.state, stateReason: check.report.stateReason }));
  let statusChanges = 0;
  const investigations: InvestigationRow[] = [];
  const drafts: MemoryDraft[] = [];
  const namedViews: MemoryNamedView[] = [];
  const deletedAt = new Map<string, { readonly deletedAt: string; readonly purgeAfter: string }>();
  const liveOf = (id: string, ownerId: string): InvestigationRow | undefined => (deletedAt.has(id) ? undefined : investigations.find((row) => row.id === id && row.ownerId === ownerId));
  const isDeletedView = (view: MemoryNamedView): boolean => view.deletedAt !== undefined;
  const basisViewOf = (id: string): MemoryNamedView | undefined => {
    const draft = drafts.find((candidate) => candidate.investigationId === id);
    return namedViews.find((view) => view.id === draft?.basedOnViewId && view.investigationId === id && !isDeletedView(view));
  };
  /** Saved, as the database answers it: the draft holds what its live named view holds. */
  const saveOf = (id: string): InvestigationSave => {
    const based = basisViewOf(id);
    const draft = drafts.find((candidate) => candidate.investigationId === id);
    return based !== undefined && draft?.contentHash === based.contentHash ? { state: 'saved', savedAt: based.createdAt } : { state: 'unsaved', savedAt: null };
  };
  const readSaveBasisOf = (investigationId: string, ownerId: string): Promise<SaveBasis | undefined> => {
    const draft = drafts.find((candidate) => candidate.investigationId === investigationId);
    const view = basisViewOf(investigationId);
    if (draft === undefined || view === undefined || !investigations.some((row) => row.id === investigationId && row.ownerId === ownerId)) return Promise.resolve(undefined);
    return Promise.resolve({
      draft: { layout: draft.layout, queryContext: draft.queryContext, notes: draft.notes, aiNotes: draft.aiNotes ?? null },
      view: { layout: view.layout, queryContext: view.queryContext, notes: view.notes, aiNotes: view.aiNotes ?? null, savedAt: view.createdAt },
    });
  };
  /** The save state as the database answers it to the person, judged as they are shown the work where something is hidden from them. */
  const answeredOf = (investigationId: string, ownerId: string, alike: ShownAlike | undefined): Promise<InvestigationSave> => answeredSave(saveOf(investigationId), alike, () => readSaveBasisOf(investigationId, ownerId));
  const storedOf = async (id: string, investigation: InvestigationRow | undefined, alikeFor?: AlikeFor): Promise<StoredInvestigation | undefined> => {
    const draft = drafts.find((candidate) => candidate.investigationId === id);
    if (investigation === undefined || draft === undefined) return undefined;
    const { savedAt } = await answeredOf(id, investigation.ownerId, alikeFor?.(investigation.sourceId));
    return { investigation, draft: { ...draft, basedOnViewId: namedViews.some((view) => view.id === draft.basedOnViewId && isDeletedView(view)) ? null : draft.basedOnViewId }, savedAt };
  };
  let deletions = 0;
  const exports = memoryExports({ investigations, isDeleted: (id) => deletedAt.has(id), now: () => Date.UTC(2026, 10, 7, 12, 0, deletions) });
  const { rows: _rows, keys: _keys, clock: _clock, ...exportStore } = exports;
  const { patternRows, patternEvents, deletedPatterns, ...patternStore } = memoryPatterns(options.failPatternEvent === undefined ? {} : { failPatternEvent: options.failPatternEvent });
  const preferences = new Map<string, Preferences>();
  const approvals = new Map<string, LookupApprovalEntry & { status: 'waiting' | 'used'; createdAtMs: number }>();
  // a store that is given a record asks it at each write, as the Postgres store does in the write's transaction; one that is given none makes every write
  const asked = (condition: RecordCondition | undefined): void => {
    if (options.recordedRules !== undefined) condition?.(options.recordedRules);
  };
  return {
    async addLookupApproval(entry, now, limit, beforeWrite) {
      await beforeWrite?.();
      for (const [id, held] of approvals) if (held.actorId === entry.actorId && (held.status === 'used' || held.expiresAtMs <= now)) approvals.delete(id);
      const waiting = [...approvals.values()].filter((held) => held.actorId === entry.actorId).sort((a, b) => a.createdAtMs - b.createdAtMs);
      const usedUp = waiting.length >= limit ? waiting.slice(0, waiting.length - limit + 1) : [];
      for (const held of usedUp) held.status = 'used';
      approvals.set(entry.id, { ...entry, status: 'waiting', createdAtMs: now });
      return { usedUp: usedUp.map((held) => held.id) };
    },
    async claimLookupApproval(id, binding, now, beforeWrite) {
      await beforeWrite?.();
      const held = approvals.get(id);
      if (held === undefined) return 'unknown';
      if (held.actorId !== binding.actorId || held.investigationId !== binding.investigationId || held.sourceId !== binding.sourceId) return 'other';
      if (held.status === 'used') return 'used';
      if (held.expiresAtMs <= now) {
        approvals.delete(id);
        return 'expired';
      }
      held.status = 'used';
      return 'claimed';
    },
    async readSettings() {
      return {};
    },
    async readSavedRetention() {
      return undefined;
    },
    async readSavedThreadRetention() {
      return undefined;
    },
    async hasAssistantChats() {
      return false;
    },
    async keptChatsExist() {
      return false;
    },
    async removeKeptChats() {
      return 0;
    },
    async readSavedDays() {
      return undefined;
    },
    async readSettingChanges() {
      return [];
    },
    async writeSetting() {
      return 'stale';
    },
    async readPreferences(userId) {
      return preferences.get(userId) ?? {};
    },
    async writePreferences(userId, written, beforeWrite) {
      await beforeWrite?.();
      const stored = { ...(preferences.get(userId) ?? {}), ...written };
      preferences.set(userId, stored);
      return stored;
    },
    ...exportStore,
    ...patternStore,
    patternRows,
    patternEvents,
    deletedPatterns,
    exports,
    checks,
    namedViews,
    investigations,
    drafts,
    initialize: async (_identityMode, condition) => asked(condition),
    deployment: () => Promise.resolve({ edition: LOCAL_IDENTITY.edition, identityMode: LOCAL_IDENTITY.identityMode }),
    localPrincipal: () => Promise.resolve(LOCAL_IDENTITY.principal),
    syncSources: async (sources: readonly SourceModel[], condition?: RecordCondition) => {
      asked(condition);
      if (options.failSources === true) throw new Error('the sources could not be written');
      rows = sources.map((source) => rows.find((row) => row.id === source.id) ?? { id: source.id, alias: source.id, state: 'unknown', stateReason: null, synthetic: source.synthetic, lastTestAt: null });
      return [];
    },
    listSources: (ids) => (options.failSources === true ? Promise.reject(new Error('the sources could not be read')) : Promise.resolve(ids === undefined ? rows : rows.filter((row) => ids.includes(row.id)))),
    hasActiveSource: (sourceId) => Promise.resolve(!(options.inactiveSources ?? []).includes(sourceId)),
    recordSourceCheck: async (check, beforeWrite, condition) => {
      asked(condition);
      if (options.failRecording === true) throw new Error('the check could not be written');
      // with no look the check is held at once, as for a caller that does not wait
      if (beforeWrite !== undefined) await beforeWrite();
      checks.push({ ...check, report: sourceTestReportSchema.parse(check.report) });
      rows = rows.map((row) =>
        row.id === check.report.sourceId ? { ...row, state: check.report.state, stateReason: check.report.stateReason, lastTestAt: check.report.checkedAt } : row,
      );
    },
    latestQualifyingChecks: (sources, since) =>
      Promise.resolve(
        sources.flatMap((source) => {
          const found = [...checks]
            .reverse()
            .find((check) => check.report.sourceId === source.id && check.identityHash === source.identityHash && check.configHash === source.configHash && check.report.checkedAt >= since && check.report.server !== null);
          return found === undefined ? [] : [{ sourceId: source.id, checkedAt: found.report.checkedAt, report: found.report }];
        }),
      ),
    latestChecksFor: (sources) =>
      options.failChecks === true
        ? Promise.reject(new Error('the checks could not be read'))
        : Promise.resolve(
        sources.flatMap((source) => {
          const found = [...checks].reverse().find((check) => check.report.sourceId === source.id && check.identityHash === source.identityHash && check.configHash === source.configHash);
          return found === undefined ? [] : [{ sourceId: source.id, checkedAt: found.report.checkedAt, report: found.report }];
        }),
      ),
    rebindSource: async (sourceId, identityHash, beforeCommit) => {
      if (options.failRebind === true) throw new Error('the investigations could not be written');
      if ((options.inactiveSources ?? []).includes(sourceId) || !rows.some((row) => row.id === sourceId)) return { outcome: 'unknown-source' };
      if ((options.storedIdentityHashes?.[sourceId] ?? identityHash) !== identityHash) return { outcome: 'not-synced' };
      if (!checks.some((check) => check.report.sourceId === sourceId && check.identityHash === identityHash && check.report.server !== null)) return { outcome: 'not-tested' };
      const stale = investigations.filter((row) => row.sourceId === sourceId && row.sourceIdentityHash !== identityHash);
      if (stale.length > 0) {
        const old = [...new Set(stale.map((row) => row.sourceIdentityHash))].sort();
        await beforeCommit({ investigations: stale.length, oldIdentityHashes: old.slice(0, MAX_REPORTED_OLD_HASHES), oldIdentityHashCount: old.length }, MEMORY_TRANSACTION);
        for (const row of stale) investigations[investigations.indexOf(row)] = { ...row, sourceIdentityHash: identityHash };
      }
      return { outcome: 'rebound', count: stale.length };
    },
    markSourceUnchecked: async (sourceId, reason, source, condition) => {
      asked(condition);
      // the rule of the Postgres store: only when no check of any copy qualifies
      if (decideSourceState(storedChecksOf(sourceId), source).decidedBy === null) {
        rows = rows.map((row) => (row.id === sourceId ? { ...row, state: 'unknown', stateReason: reason } : row));
      }
    },
    // Only the Postgres suite proves the rule that a fresher test wins over a ping; this double decides a reachable ping by the same rule as the Postgres store (the newest qualifying check) and an unreachable one by its sentence.
    applyPingState: async (change: PingStateChange, condition?: RecordCondition) => {
      asked(condition);
      if (options.failPingState === true) throw new Error('the state could not be written');
      const row = rows.find((candidate) => candidate.id === change.sourceId);
      if (row === undefined) return false;
      const shown = decideSourceState(storedChecksOf(change.sourceId), { identityHash: change.identityHash, configHash: change.configHash });
      const next = change.reachable ? { state: shown.state as SourceRow['state'], stateReason: shown.stateReason } : { state: 'unavailable' as const, stateReason: change.reason };
      const changed = row.state !== next.state || row.stateReason !== next.stateReason;
      rows = rows.map((candidate) => (candidate.id === change.sourceId ? { ...candidate, ...next } : candidate));
      return changed;
    },
    createInvestigation: async (input: NewInvestigation): Promise<CreatedInvestigation> => {
      if (options.failInvestigations === true) return Promise.reject(new Error('the investigation could not be written'));
      const checked = checkedDraft(input.draft);
      if (!checked.ok) return Promise.reject(checked.error);
      const draft = checked.draft;
      const reusable = input.caseRef === null ? undefined : reusableOf(investigations, { ownerId: input.ownerId, sourceId: input.sourceId, caseRef: input.caseRef, entityType: input.startingEntityType, stableId: input.startingStableId });
      if (reusable !== undefined) return Promise.resolve({ row: reusable, created: false });
      await input.beforeWrite?.();
      const now = new Date(Date.UTC(2026, 10, 5, 12, 0, investigations.length)).toISOString();
      const row: InvestigationRow = { id: input.id, sourceId: input.sourceId, sourceIdentityHash: input.sourceIdentityHash, ownerId: input.ownerId, title: input.title, titleSource: 'generated', caseRef: input.caseRef, startingEntityType: input.startingEntityType, startingStableId: input.startingStableId, status: 'open', createdAt: now, lastEditedAt: now, closedAt: null, archivedAt: null, version: 1 };
      investigations.push(row);
      drafts.push({ id: draft.id, version: 1, layout: draft.layout, queryContext: draft.queryContext, notes: null, mappingHash: draft.mappingHash, basedOnViewId: null, investigationId: input.id, contentHash: draft.contentHash, counts: { nodeCount: draft.nodeCount, edgeCount: draft.edgeCount, countsPolicyVersion: draft.countsPolicyVersion }, access: draft.access });
      return Promise.resolve({ row, created: true });
    },
    findReusableInvestigation: (query) => Promise.resolve(reusableOf(investigations, query)),
    readInvestigationSourceId: (id, ownerId) => Promise.resolve(investigations.find((candidate) => candidate.id === id && candidate.ownerId === ownerId)?.sourceId),
    readInvestigation: (id, ownerId, alikeFor) => storedOf(id, liveOf(id, ownerId), alikeFor),
    // the projection is SQL, so it is tested over a real database; here a test sets the rows
    listTrailEvents: () => Promise.resolve([]),
    liveInvestigations: () => Promise.resolve([]),
    listTrailChoices: () => Promise.resolve({ actors: [], actions: [] }),
    countTrail: () => Promise.resolve({ events: 0, requests: 0 }),
    listTrailMonths: () => Promise.resolve([]),
    readOversightTarget: (id) => {
      const row = investigations.find((candidate) => candidate.id === id && !deletedAt.has(id));
      return Promise.resolve(row === undefined ? undefined : { ownerId: row.ownerId, sourceId: row.sourceId });
    },
    readForOversight: (id) => {
      const investigation = investigations.find((row) => row.id === id && !deletedAt.has(id));
      const draft = drafts.find((candidate) => candidate.investigationId === id);
      if (investigation === undefined || draft === undefined) return Promise.resolve(undefined);
      const [newest] = namedViews.filter((view) => view.investigationId === id && !isDeletedView(view)).sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1));
      const { layout, queryContext } = newest ?? draft;
      return Promise.resolve({ investigation, ownerName: options.userNames?.[investigation.ownerId] ?? LOCAL_IDENTITY.principal.displayName, layout, queryContext, mappingHash: newest?.mappingHash ?? draft.mappingHash });
    },
    readDeletedInvestigation: (id, ownerId, alikeFor) => storedOf(id, deletedAt.has(id) ? investigations.find((row) => row.id === id && row.ownerId === ownerId) : undefined, alikeFor),
    saveDraft: async (write): Promise<DraftWriteResult> => {
      const investigation = liveOf(write.investigationId, write.ownerId);
      const draft = drafts.find((candidate) => candidate.investigationId === write.investigationId);
      if (investigation === undefined || draft === undefined) return { outcome: 'not-found' };
      const readOnly = readOnlyStatusOf(investigation.status);
      if (readOnly !== undefined) return { outcome: 'read-only', status: readOnly };
      if (draft.version !== write.expectedVersion) return { outcome: 'conflict' };
      const contentHash = write.contentHashOf({ aiNotes: draft.aiNotes ?? null });
      await write.beforeWrite?.();
      // every accepted write keeps its writer's access, one that changes nothing else too
      const kept = { ...draft, access: write.access };
      drafts[drafts.indexOf(draft)] = kept;
      if (contentHash === draft.contentHash && draft.mappingHash === write.mappingHash) return { outcome: 'unchanged', version: draft.version, save: await answeredOf(write.investigationId, write.ownerId, write.shownAlike) };
      if (contentHash === draft.contentHash) {
        drafts[drafts.indexOf(kept)] = { ...kept, version: draft.version + 1, mappingHash: write.mappingHash };
        return { outcome: 'saved', version: draft.version + 1, save: await answeredOf(write.investigationId, write.ownerId, write.shownAlike) };
      }
      const saved = { ...kept, version: draft.version + 1, layout: write.layout, queryContext: write.queryContext, notes: write.notes, mappingHash: write.mappingHash, contentHash, counts: { nodeCount: write.nodeCount, edgeCount: write.edgeCount, countsPolicyVersion: write.countsPolicyVersion } };
      const edit = write.shownAlike?.({ layout: draft.layout, queryContext: draft.queryContext, notes: draft.notes, aiNotes: draft.aiNotes ?? null }, { layout: write.layout, queryContext: write.queryContext, notes: write.notes, aiNotes: draft.aiNotes ?? null }) !== true;
      drafts[drafts.indexOf(kept)] = saved;
      if (edit) investigations[investigations.indexOf(investigation)] = { ...investigation, lastEditedAt: new Date(Date.parse(investigation.lastEditedAt) + 1000).toISOString() };
      return { outcome: 'saved', version: saved.version, save: await answeredOf(write.investigationId, write.ownerId, write.shownAlike) };
    },
    appendAiNotes: async (write): Promise<AiNotesAppendResult> => {
      const investigation = liveOf(write.investigationId, write.ownerId);
      const draft = drafts.find((candidate) => candidate.investigationId === write.investigationId);
      if (investigation === undefined || draft === undefined) return { outcome: 'not-found' };
      const readOnly = readOnlyStatusOf(investigation.status);
      if (readOnly !== undefined) return { outcome: 'read-only', status: readOnly };
      const stored = draft.aiNotes === undefined || draft.aiNotes === null ? { entries: [] } : storedAiNotesSchema.parse(draft.aiNotes);
      if (stored.entries.some((entry) => entry.tokenId === write.entry.tokenId)) return { outcome: 'already-stored', version: draft.version, save: await answeredOf(write.investigationId, write.ownerId, write.shownAlike) };
      if (draft.version !== write.expectedVersion) return { outcome: 'conflict' };
      if (stored.entries.length >= write.maxEntries) return { outcome: 'full' };
      await write.beforeWrite?.();
      const aiNotes = { entries: [...stored.entries, write.entry] };
      const contentHash = write.contentHashOf({ layout: layoutDocumentSchema.parse(draft.layout), queryContext: queryContextDocumentSchema.parse(draft.queryContext), notes: draft.notes, aiNotes });
      drafts[drafts.indexOf(draft)] = { ...draft, version: draft.version + 1, aiNotes, contentHash };
      investigations[investigations.indexOf(investigation)] = { ...investigation, lastEditedAt: new Date(Date.parse(investigation.lastEditedAt) + 1000).toISOString() };
      return { outcome: 'appended', version: draft.version + 1, save: await answeredOf(write.investigationId, write.ownerId, write.shownAlike) };
    },
    readAiNotes: async (investigationId, ownerId, shownAlike): Promise<AiNotesReadResult> => {
      const investigation = liveOf(investigationId, ownerId);
      const draft = drafts.find((candidate) => candidate.investigationId === investigationId);
      if (investigation === undefined || draft === undefined) return { outcome: 'not-found' };
      const stored = draft.aiNotes === undefined || draft.aiNotes === null ? { entries: [] } : storedAiNotesSchema.parse(draft.aiNotes);
      return { outcome: 'read', entries: stored.entries, version: draft.version, save: await answeredOf(investigationId, ownerId, shownAlike) };
    },
    renameInvestigation: async (change): Promise<TitleChangeResult> => {
      const held = liveOf(change.investigationId, change.ownerId);
      if (held === undefined) return Promise.resolve({ outcome: 'not-found' });
      const readOnly = readOnlyStatusOf(held.status);
      if (readOnly !== undefined) return Promise.resolve({ outcome: 'read-only', status: readOnly });
      if (held.version !== change.expectedVersion) return Promise.resolve({ outcome: 'conflict' });
      await change.beforeWrite?.();
      // only a typed title is compared: one made by the server may be withheld from them, and an unchanged version would confirm a guess of it
      if (held.title === change.title && held.titleSource === 'typed') return Promise.resolve({ outcome: 'unchanged', row: held });
      const row: InvestigationRow = { ...held, title: change.title, titleSource: 'typed', version: held.version + 1 };
      investigations[investigations.indexOf(held)] = row;
      return Promise.resolve({ outcome: 'renamed', row });
    },
    changeInvestigationStatus: async (change): Promise<StatusChangeResult> => {
      const held = liveOf(change.investigationId, change.ownerId);
      if (held === undefined) return { outcome: 'not-found' };
      const plan = planStatusChange(held.status, change.status);
      if (plan === 'unchanged') return { outcome: 'unchanged', row: held };
      if (held.version !== change.expectedVersion) return { outcome: 'conflict' };
      if (plan === 'not-allowed') return { outcome: 'not-allowed' };
      const now = new Date(Date.UTC(2026, 10, 6, 12, 0, statusChanges++)).toISOString();
      const timeOf = (rule: 'keep' | 'now' | 'clear', kept: string | null) => (rule === 'keep' ? kept : rule === 'now' ? now : null);
      if (options.failStatusChange === true) throw new Error('the status could not be written');
      const row: InvestigationRow = { ...held, status: change.status, closedAt: timeOf(plan.closedAt, held.closedAt), archivedAt: timeOf(plan.archivedAt, held.archivedAt), version: held.version + 1 };
      await change.beforeCommit(row, MEMORY_TRANSACTION);
      investigations[investigations.indexOf(held)] = row;
      return { outcome: 'changed', row };
    },
    saveNamedView: async (save): Promise<ViewSaveResult> => {
      const investigation = liveOf(save.investigationId, save.ownerId);
      const draft = drafts.find((candidate) => candidate.investigationId === save.investigationId);
      if (investigation === undefined || draft === undefined) return Promise.resolve({ outcome: 'not-found' });
      const frozen = readOnlyStatusOf(investigation.status);
      if (frozen !== undefined) return Promise.resolve({ outcome: 'read-only', status: frozen });
      if (draft.version !== save.expectedDraftVersion) return Promise.resolve({ outcome: 'draft-conflict' });
      if (save.title !== undefined && investigation.version !== save.title.expectedInvestigationVersion) return Promise.resolve({ outcome: 'investigation-conflict' });
      const layout = layoutDocumentSchema.parse(draft.layout);
      const queryContext = queryContextDocumentSchema.parse(draft.queryContext);
      const contentHash = save.contentHashOf({ layout, queryContext, aiNotes: draft.aiNotes ?? null });
      await save.beforeWrite?.();
      const createdAt = new Date(Date.UTC(2026, 10, 5, 13, 0, namedViews.length)).toISOString();
      namedViews.push({ id: save.viewId, investigationId: save.investigationId, name: save.name, notes: save.notes, layout, queryContext, aiNotes: draft.aiNotes ?? null, contentHash, mappingHash: draft.mappingHash, createdAt, version: 1, access: draft.access, nameGenerated: save.nameGenerated });
      drafts[drafts.indexOf(draft)] = { ...draft, version: draft.version + 1, notes: save.notes, basedOnViewId: save.viewId, contentHash };
      const changed = { ...investigation, lastEditedAt: new Date(Date.parse(investigation.lastEditedAt) + 1000).toISOString(), ...(save.title === undefined ? {} : { title: save.title.value, titleSource: 'typed' as const, version: investigation.version + 1 }) };
      investigations[investigations.indexOf(investigation)] = changed;
      return Promise.resolve({
        outcome: 'saved',
        view: { id: save.viewId, name: save.name, notes: save.notes, savedBy: { name: LOCAL_IDENTITY.principal.displayName }, createdAt, version: 1 },
        draft: { version: draft.version + 1, notes: save.notes, basedOnViewId: save.viewId },
        save: { state: 'saved', savedAt: createdAt },
        investigation: save.title === undefined ? undefined : { title: changed.title, version: changed.version },
      });
    },
    listNamedViews: (query): Promise<ViewListResult> => {
      const investigation = liveOf(query.investigationId, query.ownerId);
      const draft = drafts.find((candidate) => candidate.investigationId === query.investigationId);
      if (investigation === undefined || draft === undefined) return Promise.resolve({ outcome: 'not-found' });
      const keyOf = (view: MemoryNamedView): string => `${view.createdAt.slice(0, -1)}000Z`;
      const all = namedViews.filter((view) => view.investigationId === query.investigationId && !isDeletedView(view)).sort((left, right) => (keyOf(left) === keyOf(right) ? (left.id < right.id ? 1 : -1) : keyOf(left) < keyOf(right) ? 1 : -1));
      const after = query.after;
      const rest = after === undefined ? all : all.filter((view) => keyOf(view) < after.createdKey || (keyOf(view) === after.createdKey && view.id < after.id));
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return Promise.resolve({
        outcome: 'listed',
        items: page.map((view) => ({ nameGenerated: view.nameGenerated === true, id: view.id, name: view.name, notes: view.notes, savedBy: { name: LOCAL_IDENTITY.principal.displayName }, createdAt: view.createdAt, version: view.version })),
        next: rest.length > query.limit && last !== undefined ? { createdKey: keyOf(last), id: last.id } : undefined,
        count: all.length,
        draft: { basedOnViewId: all.some((view) => view.id === draft.basedOnViewId) ? draft.basedOnViewId : null, updatedAt: investigation.lastEditedAt },
      });
    },
    listOwnedViews: (query) => {
      const keyOf = (view: MemoryNamedView): string => `${view.createdAt.slice(0, -1)}000Z`;
      const owned = namedViews
        .filter((view) => !isDeletedView(view))
        .flatMap((view) => {
          const investigation = investigations.find((row) => !deletedAt.has(row.id) && row.id === view.investigationId && row.ownerId === query.ownerId && query.sourceIds.includes(row.sourceId));
          return investigation === undefined ? [] : [{ view, investigation }];
        })
        .sort((left, right) => (keyOf(left.view) === keyOf(right.view) ? (left.view.id < right.view.id ? 1 : -1) : keyOf(left.view) < keyOf(right.view) ? 1 : -1));
      const after = query.after;
      const rest = after === undefined ? owned : owned.filter(({ view }) => keyOf(view) < after.createdKey || (keyOf(view) === after.createdKey && view.id < after.id));
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return Promise.resolve({
        items: page.map(({ view, investigation }) => ({
          id: view.id,
          name: view.name,
          nameGenerated: view.nameGenerated === true,
          createdAt: view.createdAt,
          createdKey: keyOf(view),
          version: view.version,
          savedByName: LOCAL_IDENTITY.principal.displayName,
          investigation: { id: investigation.id, title: investigation.title, titleSource: investigation.titleSource ?? null, sourceId: investigation.sourceId, sourceAlias: rows.find((source) => source.id === investigation.sourceId)?.alias ?? investigation.sourceId, sourceIdentityHash: investigation.sourceIdentityHash, status: investigation.status, startingEntityType: investigation.startingEntityType, startingStableId: investigation.startingStableId },
        })),
        next: rest.length > query.limit && last !== undefined ? { createdKey: keyOf(last.view), id: last.view.id } : undefined,
        count: owned.length,
      });
    },
    renameNamedView: async (rename): Promise<ViewRenameResult> => {
      const investigation = liveOf(rename.investigationId, rename.ownerId);
      const view = namedViews.find((candidate) => candidate.id === rename.viewId && candidate.investigationId === rename.investigationId && !isDeletedView(candidate));
      if (investigation === undefined || view === undefined) return Promise.resolve({ outcome: 'not-found' });
      const frozen = readOnlyStatusOf(investigation.status);
      if (frozen !== undefined) return Promise.resolve({ outcome: 'read-only', status: frozen });
      if (view.version !== rename.expectedVersion) return Promise.resolve({ outcome: 'conflict' });
      await rename.beforeWrite?.();
            const renamed = { ...view, name: rename.name, nameGenerated: view.nameGenerated === true && view.name === rename.name, version: view.version + 1 };
      namedViews[namedViews.indexOf(view)] = renamed;
      return Promise.resolve({ outcome: 'renamed', view: { nameGenerated: renamed.nameGenerated, id: renamed.id, name: renamed.name, notes: renamed.notes, savedBy: { name: LOCAL_IDENTITY.principal.displayName }, createdAt: renamed.createdAt, version: renamed.version } });
    },
    readSaveBasis: readSaveBasisOf,
    readNamedViewDocuments: (investigationId, viewId, ownerId) => {
      const view = liveOf(investigationId, ownerId) === undefined ? undefined : namedViews.find((candidate) => candidate.id === viewId && candidate.investigationId === investigationId && !isDeletedView(candidate));
      return Promise.resolve(view === undefined ? undefined : { layout: view.layout, queryContext: view.queryContext });
    },
    restoreNamedView: async (restore): Promise<ViewRestoreResult> => {
      const investigation = liveOf(restore.investigationId, restore.ownerId);
      const draft = drafts.find((candidate) => candidate.investigationId === restore.investigationId);
      const view = namedViews.find((candidate) => candidate.id === restore.viewId && candidate.investigationId === restore.investigationId && !isDeletedView(candidate));
      if (investigation === undefined || draft === undefined || view === undefined) return { outcome: 'not-found' };
      const frozen = readOnlyStatusOf(investigation.status);
      if (frozen !== undefined) return { outcome: 'read-only', status: frozen };
      if (draft.version !== restore.expectedDraftVersion) return { outcome: 'draft-conflict' };
      const alike = draft.contentHash === view.contentHash || restore.shownAlike?.({ ...draft, aiNotes: draft.aiNotes ?? null }, { ...view, aiNotes: view.aiNotes ?? null }) === true;
      await restore.beforeCommit(investigation.sourceId, MEMORY_TRANSACTION);
      drafts[drafts.indexOf(draft)] = { ...draft, version: draft.version + 1, layout: view.layout, queryContext: view.queryContext, notes: view.notes, aiNotes: view.aiNotes ?? null, basedOnViewId: view.id, contentHash: view.contentHash, mappingHash: view.mappingHash ?? draft.mappingHash, access: view.access };
      if (!alike) investigations[investigations.indexOf(investigation)] = { ...investigation, lastEditedAt: new Date(Date.parse(investigation.lastEditedAt) + 1000).toISOString() };
      return { outcome: 'restored', savedAt: view.createdAt, mappingHash: view.mappingHash ?? draft.mappingHash, draft: { version: draft.version + 1, layout: view.layout, queryContext: view.queryContext, notes: view.notes, basedOnViewId: view.id, access: view.access } };
    },
    purgeExpiredInvestigations: async (beforeDelete) => {
      const expired = investigations.filter((row) => (deletedAt.get(row.id)?.purgeAfter ?? '9999') <= new Date(Date.UTC(2026, 10, 7, 12, 0, deletions)).toISOString());
      for (const row of expired) {
        await beforeDelete({ id: row.id, sourceId: row.sourceId }, MEMORY_TRANSACTION);
        investigations.splice(investigations.indexOf(row), 1);
        deletedAt.delete(row.id);
        drafts.splice(0, drafts.length, ...drafts.filter((draft) => draft.investigationId !== row.id));
        namedViews.splice(0, namedViews.length, ...namedViews.filter((view) => view.investigationId !== row.id));
      }
      return expired.length;
    },
    deleteNamedView: async (deletion): Promise<ViewDeleteResult> => {
      const investigation = liveOf(deletion.investigationId, deletion.ownerId);
      const view = namedViews.find((candidate) => candidate.id === deletion.viewId && candidate.investigationId === deletion.investigationId && !isDeletedView(candidate));
      const draft = drafts.find((candidate) => candidate.investigationId === deletion.investigationId);
      if (investigation === undefined || view === undefined || draft === undefined) return { outcome: 'not-found' };
      const frozen = readOnlyStatusOf(investigation.status);
      if (frozen !== undefined) return { outcome: 'read-only', status: frozen };
      if (view.version !== deletion.expectedVersion) return { outcome: 'conflict' };
      await deletion.beforeWrite?.();
      const when = new Date(Date.UTC(2026, 10, 7, 12, 0, deletions++)).toISOString();
      const marked = { ...view, version: view.version + 1, deletedAt: when, deletionNote: deletion.note };
      namedViews[namedViews.indexOf(view)] = marked;
      const based = namedViews.find((candidate) => candidate.id === draft.basedOnViewId && !isDeletedView(candidate));
      const saved = based !== undefined && based.contentHash === draft.contentHash;
      const stored: InvestigationSave = saved && based !== undefined ? { state: 'saved', savedAt: based.createdAt } : { state: 'unsaved', savedAt: null };
      return {
        outcome: 'deleted',
        id: view.id,
        version: marked.version,
        deletedAt: when,
        draft: { version: draft.version, basedOnViewId: based?.id ?? null },
        save: await answeredSave(stored, deletion.shownAlike, () => readSaveBasisOf(deletion.investigationId, deletion.ownerId)),
        count: namedViews.filter((candidate) => candidate.investigationId === deletion.investigationId && !isDeletedView(candidate)).length,
      };
    },
    deleteInvestigation: async (change): Promise<DeleteResult> => {
      const held = liveOf(change.investigationId, change.ownerId);
      if (held === undefined) return { outcome: 'not-found' };
      if (held.version !== change.expectedVersion) return { outcome: 'conflict' };
      const at = new Date(Date.UTC(2026, 10, 7, 12, 0, deletions++));
      const row = { ...held, version: held.version + 1 };
      const days = await change.retentionDays(MEMORY_TRANSACTION);
      await change.beforeCommit(row, MEMORY_TRANSACTION);
      const purgeAfter = new Date(at.getTime() + days * 86_400_000);
      investigations[investigations.indexOf(held)] = row;
      deletedAt.set(held.id, { deletedAt: at.toISOString(), purgeAfter: purgeAfter.toISOString() });
      return { outcome: 'deleted', row, deletedAt: at.toISOString(), purgeAfter: purgeAfter.toISOString() };
    },
    restoreInvestigation: async (change): Promise<RestoreResult> => {
      const held = investigations.find((row) => row.id === change.investigationId && row.ownerId === change.ownerId);
      const marks = deletedAt.get(change.investigationId);
      if (held === undefined || marks === undefined || marks.purgeAfter <= new Date(Date.UTC(2026, 10, 7, 12, 0, deletions)).toISOString()) return { outcome: 'not-found' };
      if (held.version !== change.expectedVersion) return { outcome: 'conflict' };
      const row = { ...held, version: held.version + 1 };
      await change.beforeCommit(row, MEMORY_TRANSACTION);
      investigations[investigations.indexOf(held)] = row;
      deletedAt.delete(held.id);
      return { outcome: 'restored', row };
    },
    readLibrary: (read) => {
      const snapshot = investigations.filter((row) => !deletedAt.has(row.id));
      // whether a row's title or case reference holds the text, the title being the one the row shows
      const holdsText = (row: InvestigationRow, fragment: string, withheld: WithheldRows | undefined): boolean => {
        const hidden = withheld !== undefined && (withheld.sourceIds.includes(row.sourceId) || (withheld.current?.some((each) => each.sourceId === row.sourceId && each.identityHash === row.sourceIdentityHash) === false));
        const keyed = withheld?.keyed?.find((each) => each.sourceId === row.sourceId && each.entityType === row.startingEntityType);
        const id = row.startingStableId ?? '';
        const holdsKeyed = keyed !== undefined && row.titleSource !== 'typed' && (row.title.endsWith(` ${id}`) || (Array.from(row.title).length === MAX_TITLE_LENGTH && row.title.endsWith('…')) || id.startsWith('~e1:'));
        const title = hidden && row.titleSource !== 'typed' ? WITHHELD_TITLE : holdsKeyed ? keyed.name : row.title;
        return title.toLowerCase().includes(fragment) || (row.caseRef?.toLowerCase().includes(fragment) ?? false);
      };
      const ownedBy = (row: InvestigationRow, ownerId: string | null): boolean => ownerId === null || row.ownerId === ownerId;
      const matching = (query: MatchQuery): InvestigationRow[] => {
        const fragment = query.text?.toLowerCase();
        return snapshot.filter(
          (row) =>
            ownedBy(row, query.ownerId) &&
            row.status === query.status &&
            query.sourceIds.includes(row.sourceId) &&
            (query.sourceId === undefined || row.sourceId === query.sourceId) &&
            (fragment === undefined || holdsText(row, fragment, query.withheld)),
        );
      };
      return read({
        readSaveBasis: readSaveBasisOf,
        listInvestigationSourceIds: (ownerId) => {
          if (options.failList === true) return Promise.reject(new Error('the investigations could not be read'));
          return Promise.resolve([...new Set(snapshot.filter((row) => ownedBy(row, ownerId)).map((row) => row.sourceId))]);
        },
        listInvestigations: (query) => {
          if (options.failList === true) return Promise.reject(new Error('the investigations could not be read'));
          const keyOf = (row: InvestigationRow): string => `${row.lastEditedAt.slice(0, -1)}000Z`;
          const after = query.after;
          const listed: OwnedListedInvestigation[] = matching(query)
            .map((row) => ({ ...row, sourceAlias: rows.find((source) => source.id === row.sourceId)?.alias ?? row.sourceId, ownerName: options.userNames?.[row.ownerId] ?? LOCAL_IDENTITY.principal.displayName, save: saveOf(row.id), ...(drafts.find((draft) => draft.investigationId === row.id)?.counts ?? { nodeCount: 0, edgeCount: 0, countsPolicyVersion: 'none' }), lastEditedKey: keyOf(row) }))
            .sort((left, right) => (left.lastEditedKey < right.lastEditedKey ? 1 : left.lastEditedKey > right.lastEditedKey ? -1 : left.id < right.id ? 1 : -1))
            .filter((row) => after === undefined || row.lastEditedKey < after.editedKey || (row.lastEditedKey === after.editedKey && row.id < after.id));
          return Promise.resolve(listed.slice(0, query.limit));
        },
        readNamedInvestigations: (query) =>
          Promise.resolve(
            snapshot
              .filter((row) => row.ownerId === query.ownerId && query.ids.includes(row.id) && query.sourceIds.includes(row.sourceId) && (query.anyStatus === true || row.status === 'open'))
              .map((row) => ({ ...row, sourceAlias: rows.find((source) => source.id === row.sourceId)?.alias ?? row.sourceId })),
          ),
        countMatching: (query) => Promise.resolve(matching(query).length),
        countInvestigations: (query) => {
          if (options.failCounts === true) return Promise.reject(new Error('the counts could not be read'));
          const counted = snapshot.filter((row) => ownedBy(row, query.ownerId) && row.status === 'open' && query.sourceIds.includes(row.sourceId));
          return Promise.resolve({ investigations: counted.length, sources: new Set(counted.map((row) => row.sourceId)).size });
        },
        countEveryInvestigation: (query) => {
          if (options.failCounts === true) return Promise.reject(new Error('the counts could not be read'));
          const restorable = (id: string): boolean => (deletedAt.get(id)?.purgeAfter ?? '') > new Date().toISOString();
          return Promise.resolve(investigations.filter((row) => row.ownerId === query.ownerId && query.sourceIds.includes(row.sourceId) && (!deletedAt.has(row.id) || restorable(row.id))).length);
        },
        countNamedViews: () => {
          if (options.failCounts === true) return Promise.reject(new Error('the counts could not be read'));
          return Promise.resolve({ views: 0, lastEditedAt: null });
        },
        listDeletedInvestigationSourceIds: (ownerId) => Promise.resolve([...new Set(investigations.filter((row) => row.ownerId === ownerId && deletedAt.has(row.id)).map((row) => row.sourceId))]),
        listDeletedInvestigations: (query) => {
          const fragment = query.text?.toLowerCase();
          const listed: ListedInvestigation[] = investigations
            .flatMap((row) => {
              const marks = deletedAt.get(row.id);
              return marks === undefined || row.ownerId !== query.ownerId || !query.sourceIds.includes(row.sourceId) || (query.sourceId !== undefined && row.sourceId !== query.sourceId) || (fragment !== undefined && !holdsText(row, fragment, query.withheld)) ? [] : [{ row, marks }];
            })
            .map(({ row, marks }) => ({ ...row, deletedAt: marks.deletedAt, purgeAfter: marks.purgeAfter, sourceAlias: rows.find((source) => source.id === row.sourceId)?.alias ?? row.sourceId, save: saveOf(row.id), nodeCount: 0, edgeCount: 0, countsPolicyVersion: 'none', lastEditedKey: `${marks.deletedAt.slice(0, -1)}000Z` }))
            .sort((left, right) => (left.lastEditedKey < right.lastEditedKey ? 1 : left.lastEditedKey > right.lastEditedKey ? -1 : left.id < right.id ? 1 : -1))
            .filter((row) => query.after === undefined || row.lastEditedKey < query.after.editedKey || (row.lastEditedKey === query.after.editedKey && row.id < query.after.id));
          return Promise.resolve(listed.slice(0, query.limit));
        },
        countDeletedMatching: (query) => {
          const fragment = query.text?.toLowerCase();
          return Promise.resolve(investigations.filter((row) => deletedAt.has(row.id) && row.ownerId === query.ownerId && query.sourceIds.includes(row.sourceId) && (query.sourceId === undefined || row.sourceId === query.sourceId) && (fragment === undefined || holdsText(row, fragment, query.withheld))).length);
        },
      });
    },
    readiness: () => Promise.resolve(readinessReport({ database: 'ok', migrations: 'ok' })),
    ensureAuditPartition: () => Promise.resolve(),
    purgeExpiredPatternHistory: () => Promise.resolve(0),
    recordedTypeRules: () => Promise.resolve(options.recordedRules ?? {}),
    recordOfSources: () => Promise.resolve({ rules: options.recordedRules ?? {}, unreadable: new Set<string>() }),
    referenceKey: () => Promise.resolve((key ??= randomBytes(32))),
    close: () => Promise.resolve(),
  };
}
