import { createHash, randomUUID } from 'node:crypto';
import type { AuditFileCheck } from '../audit/admin-export.js';
import { type AuditTransaction, type CaseSummarizer, type ElementRef, type CreateExportResponse, type ExportFormat, type ExportRecord, type ExportRequest, type ExportSummary, type GraphEdge, type GraphNode, type PolicyDecision, latestObservedOf, loadedNeighborCountsOf, tableEntityKey, TransactionNotCommittedError, sameAllowance, type SourceProfile, type StoredElements, type TableColumn, type TableExportRequest, type TableRowContext, type TableTab, type ViewExportRequest } from '@neburyx/contracts';
import type { AppStore } from '../app-store.js';
import type { ExportRow, ExportStore } from '../db/exports-repository.js';
import type { InvestigationStore } from '../db/investigations-repository.js';
import { AppError, RulesRefusal } from '../errors.js';
import { sourceStateOf } from '../investigations/investigation-service.js';
import type { StoredReferences } from '../investigations/stored-references.js';
import type { ReadRefsService } from '../graph/read-refs-service.js';
import { restrictionOf, type Restriction } from '../mapping/narrow.js';
import { checkLimitPassed, createReferenceCheck, namesNothing } from '../investigations/visible-items.js';
import { sourceChangedRefusal } from '../investigations/read-only.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { MappingModel } from '../mapping/model.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { buildSourceProfile } from '../registry/profile.js';
import { isRevealPermitted } from '../masking/reveal-permit.js';
import { type AuditEvent, type AuditSink, type PolicyProvider, type Principal } from '../seams/seams.js';
import { entitiesCsvOf, relationshipsCsvOf, summaryCsvOf } from './csv.js';
import { contentTypeOf, exportFilename, tableExportFilename } from './filename.js';
import { checkableReferencesOf, namedByEntityTable, namedElementsOf, rowReferencesOf } from './held-references.js';
import { withoutMemberCounts } from './unlisted-figures.js';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from './limits.js';
import { exportHeaderLinesOf, exportHeaderOf } from './header.js';
import { exportJsonOf } from './json-file.js';
import { removeReleasedFile } from './released-file.js';
import type { ExportFileStore } from './store.js';
import type { ShownReader } from './shown-reader.js';
import { checkEnds, checkSupporting, checkedTableColumns, edgesInRequestOrder, endsOfRead, entitiesTableFileOf, entityRefsOf, inRequestOrder, relationshipsTableFileOf, tableLineOf, touchesListed } from './table-file.js';
import { zipOf } from './zip.js';
import { personAnswerOf, sourceDecisionOf, type DeclaredTypesOf } from '../identity/source-decision.js';
import { UUID } from '../investigations/investigation-service.js';

const EXPORT_CREATE_AUDIT_ACTION = 'export.create';
const EXPORT_DOWNLOAD_AUDIT_ACTION = 'export.download';
const ENTITIES_FILE = 'entities.csv';
const RELATIONSHIPS_FILE = 'relationships.csv';
const SUMMARY_FILE = 'summary.csv';

interface Deps {
  /** The days a file made now is kept; rejects when the saved setting cannot be read. */
  readonly retentionDays: () => Promise<number>;
  readonly store: ExportStore & Pick<InvestigationStore, 'readInvestigation'> & Pick<AppStore, 'listSources'>;
  readonly files: ExportFileStore;
  readonly reader: ShownReader;
  readonly mapping: MappingModel;
  readonly access: SourceAccess;
  /** Puts a reference into the form a row keeps, and a row's back into the form it is read by. */
  readonly references: Pick<StoredReferences, 'toStored' | 'entityId' | 'rawValue'>;
  /** Reads what a file holds again, before its bytes or its record are told to a person a type is hidden from. */
  readonly readRefs: ReadRefsService;
  readonly policy: PolicyProvider;
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  /** Where the events of the export and the download go: written directly, in the change's transaction where there is one, and a failure fails the call. */
  readonly audit: AuditSink;
  /** Where the events of a refusal go: queued, and never failing the refusal. */
  readonly refusalAudit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
  /** The installed case summarizer, as the extension routes get it; read when a request carries a token. */
  readonly summarizer?: () => CaseSummarizer;
  /** Whether the AI preview is on: with it off a token is refused as when none is available. */
  readonly previewOn?: boolean;
  readonly clock?: () => Date;
  /** Judges the stored exports of the audit log, which name no investigation and no source; absent, none is handed out. */
  readonly auditFiles?: AuditFileCheck;
}

interface CreateExportCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly investigationId: string;
  readonly request: ExportRequest;
  readonly signal?: AbortSignal;
  /** Asked right before the file is kept, inside the transaction that keeps it. */
  readonly beforeWrite?: () => Promise<void>;
  /** Whether the AI case summary is still on where the console can turn it off; a file that holds one is not made once it is not. */
  readonly summaryStillOn?: () => Promise<boolean>;
}

interface ExportDownload {
  readonly bytes: Buffer;
  readonly filename: string;
  readonly contentType: string;
}

export interface ExportService {
  create(call: CreateExportCall): Promise<CreateExportResponse>;
  get(call: { readonly traceId: string; readonly principal: Principal; readonly id: string; readonly signal?: AbortSignal }): Promise<ExportRecord>;
  download(call: { readonly traceId: string; readonly principal: Principal; readonly id: string; readonly signal?: AbortSignal; readonly stillAllowed?: () => Promise<boolean> }): Promise<ExportDownload>;
  /** Whether the record of a file of theirs may be told again to a person a type is hidden from: everything the file names still comes back to them. */
  showsFile(call: { readonly traceId: string; readonly principal: Principal; readonly id: string; readonly signal?: AbortSignal }, under: { readonly restriction: Restriction; readonly policyVersion: string }): Promise<boolean>;
}

type DownloadRefusal = 'access-changed' | 'export-source-changed' | 'export-not-allowed';

/** What the person may have of a file of theirs: what a type hidden from them now is, and the version they were judged under. */
interface Servable {
  readonly restriction: Restriction | undefined;
  readonly policyVersion: string;
}

/** Why the person may not have a file now. `keepsFile`: a later request may still have it. `result` is `refused` where nothing could be decided about the person's access. */
interface Refusal {
  readonly reason: DownloadRefusal;
  readonly keepsFile: boolean;
  readonly result: 'denied' | 'refused';
}

/** Whether the policy gave no decision: its answer is then neither an allowance nor a refusal. */
const AUDIT_EXPORT_DOWNLOAD_AUDIT_ACTION = 'audit.export.download';

const undecided = (decision: PolicyDecision): boolean => !decision.allowed && decision.reason === 'policy-unavailable';

function exportRecordOf(row: ExportRow): ExportRecord {
  if (row.format === 'png') throw new AppError('INTERNAL_ERROR');
  return { id: row.id, status: row.status, format: row.format, filename: row.filename, sizeBytes: row.sizeBytes, createdAt: row.createdAt, expiresAt: row.expiresAt };
}

/** How a file is made: with masking or not, and whether the person's access hides a type. */
interface FileFacts {
  readonly requested: boolean;
  readonly restricted: boolean;
}

function exportBytesOf(format: ExportFormat, source: string, exportedAt: Date, { requested, restricted }: FileFacts, read: { readonly nodes: readonly GraphNode[]; readonly edges: readonly GraphEdge[]; readonly omitted: boolean; readonly maskedFields: number; readonly notRetrieved: Parameters<typeof exportHeaderOf>[0]['notRetrieved']; readonly uncounted: number }, summary?: ExportSummary): Buffer {
  const header = exportHeaderOf({ source, exportedAt, shown: read.nodes.length, notRetrieved: read.notRetrieved, uncounted: read.uncounted, maskedFields: read.maskedFields, requested, omitted: read.omitted });
  const edges = restricted ? withoutMemberCounts(read.edges) : read.edges;
  if (format === 'json') return exportJsonOf(header, read.nodes, edges, summary);
  return zipOf([
    { name: ENTITIES_FILE, bytes: entitiesCsvOf(header, read.nodes) },
    { name: RELATIONSHIPS_FILE, bytes: relationshipsCsvOf(header, edges) },
    ...(summary === undefined ? [] : [{ name: SUMMARY_FILE, bytes: summaryCsvOf(header, summary, edges) }]),
  ]);
}

type ExportRead = Parameters<typeof exportBytesOf>[4] & { readonly unresolvedCount: number };

/**
 * Neighbors (loaded) and Last observed (UTC) from the supporting relationships, as the table computes them: the time over every one of them, the neighbours over the ends the browser named as
 * loaded (and the listed rows), each of which must be an end of a read support; `undefined` when one is not. Where a type is hidden, a number that counts a neighbour the file does not list is
 * written unknown.
 */
function computedColumnsOf(nodes: readonly GraphNode[], supporting: readonly GraphEdge[], namedLoaded: readonly ElementRef[], restricted: boolean): Pick<TableRowContext, 'lastObserved' | 'neighbors'> | undefined {
  const ends = new Set(supporting.flatMap((edge) => [tableEntityKey(edge.from), tableEntityKey(edge.to)]));
  const named = namedLoaded.map(tableEntityKey);
  if (named.some((key) => !ends.has(key))) return undefined;
  const listed = new Set(nodes.map((node) => tableEntityKey(node.ref)));
  const counted = loadedNeighborCountsOf(new Set([...listed, ...named]), supporting);
  if (!restricted) return { lastObserved: latestObservedOf(supporting), neighbors: counted };
  const amongListed = loadedNeighborCountsOf(listed, supporting.filter((edge) => listed.has(tableEntityKey(edge.from)) && listed.has(tableEntityKey(edge.to))));
  return { lastObserved: latestObservedOf(supporting), neighbors: new Map([...counted].map(([key, count]) => [key, count === amongListed.get(key) ? count : ('unknown' as const)])) };
}

type TableRead = Awaited<ReturnType<ShownReader['read']>>;

interface BuiltTable {
  readonly bytes: Buffer;
  readonly rows: number;
}

function tableHeader(request: TableExportRequest, read: TableRead, requested: boolean, shown: number | 'unknown', rows: number, sourceId: string, exportedAt: Date) {
  return { lines: exportHeaderLinesOf({ source: sourceId, exportedAt, shown, notRetrieved: read.notRetrieved, uncounted: read.uncounted, maskedFields: read.maskedFields, requested, omitted: false, table: tableLineOf(request.tab, rows) }) };
}

/** The Entities file, or `undefined` when a support end named as loaded is not an end of a read support. */
function entitiesFile(request: TableExportRequest, read: TableRead, facts: FileFacts, columns: readonly TableColumn[], profile: SourceProfile, sourceName: string, exportedAt: Date): BuiltTable | undefined {
  const refs = entityRefsOf(request);
  const nodes = inRequestOrder(refs, read.nodes);
  if (nodes === undefined) throw new AppError('INVALID_REQUEST', { reason: 'export-view-changed' });
  const computed = computedColumnsOf(nodes, read.edges, request.supporting?.loaded ?? [], facts.restricted);
  if (computed === undefined) return undefined;
  const header = tableHeader(request, read, facts.requested, nodes.length, nodes.length, profile.sourceId, exportedAt);
  return { bytes: entitiesTableFileOf(header, columns, nodes, { profile, sourceName, ...computed }), rows: nodes.length };
}

/** The Relationships file, or `undefined` when the read ends are not exactly the ends of the read relationships. */
function relationshipsFile(request: TableExportRequest, read: TableRead, facts: FileFacts, columns: readonly TableColumn[], profile: SourceProfile, sourceName: string, exportedAt: Date): BuiltTable | undefined {
  const edges = edgesInRequestOrder(request, read.edges);
  if (edges === undefined) throw new AppError('INVALID_REQUEST', { reason: 'export-view-changed' });
  const ends = endsOfRead(edges, read.nodes);
  if (ends === undefined) return undefined;
  // where a type is hidden, the number of entities is told only where the file's rows name every one of them
  const sides = (['from', 'to'] as const).filter((side) => columns.some((column) => column.kind === 'builtIn' && column.id === side));
  const listed = new Set(sides.flatMap((side) => edges.map((edge) => tableEntityKey(edge[side]))));
  const header = tableHeader(request, read, facts.requested, facts.restricted && listed.size !== ends.size ? 'unknown' : ends.size, edges.length, profile.sourceId, exportedAt);
  return { bytes: relationshipsTableFileOf(header, columns, facts.restricted ? withoutMemberCounts(edges) : edges, ends, { profile, sourceName }), rows: edges.length };
}

/** The listed relationships sorted by kind, as the shown reader reads them. */
function edgeRefsByKind(request: TableExportRequest): Pick<Parameters<ShownReader['read']>[0], 'edges' | 'aggregates' | 'derived'> {
  const rows = request.rows.flatMap((row) => ('entityType' in row ? [] : [row]));
  return {
    edges: rows.flatMap((row) => ('stableId' in row ? [row] : [])),
    aggregates: rows.flatMap((row) => ('aggregate' in row ? [row] : [])),
    derived: rows.flatMap((row) => ('derived' in row ? [row] : [])),
  };
}

type AuditedExport = { readonly format: 'json' | 'csv'; readonly kind?: 'table-csv'; readonly tab?: TableTab; readonly rows?: number; readonly columns?: number; readonly entities?: number; readonly relationships?: number; readonly maskedFields?: number; readonly summary?: { readonly runId: string; readonly kept: number; readonly dropped: number } };

interface KeptSource {
  readonly retentionDays: number;
  readonly sourceId: string;
  readonly sourceIdentityHash: string;
  /** The decision the file was read under, asked before the read. */
  readonly policyVersion: string;
}

interface KeptFile {
  readonly kind: 'view' | 'table-csv';
  readonly format: ExportFormat;
  readonly bytes: Buffer;
  readonly filename: string;
  readonly masked: boolean;
  readonly maskedFields: number;
  /** Every element the file names. */
  readonly named: StoredElements;
  readonly restricted: boolean;
  readonly detail: AuditedExport;
}

export function createExportService(deps: Deps): ExportService {
  const now = deps.clock ?? (() => new Date());
  const checkReferences = createReferenceCheck({ access: deps.access, readRefs: deps.readRefs });

  /** A failing audit sink fails the call closed: nothing is kept or handed out that the audit does not know of. */
  async function record(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId?: string | undefined; readonly investigationId?: string | undefined; readonly action: string; readonly detail: { readonly format: 'json' | 'csv' | 'png'; readonly kind?: 'table-csv' | 'audit-csv'; readonly tab?: TableTab; readonly rows?: number; readonly columns?: number; readonly entities?: number; readonly relationships?: number; readonly maskedFields?: number; readonly summary?: { readonly runId: string; readonly kept: number; readonly dropped: number } } }, transaction?: AuditTransaction): Promise<void> {
    try {
      await deps.audit.record({ actorId: call.principal.id, actorRole: call.principal.role, action: call.action, result: 'success', ...(call.sourceId === undefined ? {} : { sourceId: call.sourceId }), ...(call.investigationId === undefined ? {} : { investigationId: call.investigationId }), traceId: call.traceId, detail: { export: call.detail } }, transaction === undefined ? undefined : { transaction });
    } catch {
      deps.logger.warn({ event: 'export.audit_failed', action: call.action }, 'export audit write failed');
      throw new AppError('AUDIT_UNAVAILABLE');
    }
  }

  /** Whatever the policy throws is answered as one fault: it may not choose this answer. A refusal by the rules of the source is its own. */
  const oneFault = (error: unknown): never => {
    if (error instanceof RulesRefusal) throw error;
    deps.logger.warn({ event: 'identity.capability_check_failed' }, 'what the person may do could not be read; the request is not run');
    throw new AppError('INTERNAL_ERROR');
  };

  /** The row is committed as expired before its file goes; a removal that fails is left to the cleanup task, and the file of a row another path already took is left to that path. */
  async function expire(id: string, storageKey: string): Promise<void> {
    if (await deps.store.expireExport(id)) await removeReleasedFile(deps.files, deps.store, storageKey).catch(() => undefined);
  }

  /** The record of a refusal is not what refuses: a writer that rejects is told of the loss, and the person gets the same answer. */
  async function recordRefusal(event: AuditEvent): Promise<void> {
    await deps.refusalAudit.record(event).catch(() => deps.refusalAudit.failed?.(event));
  }

  /** The investigation a file's event names: only one that is still the caller's, so that a refusal never confirms another's. */
  const ownedInvestigationOf = (principal: Principal, row: { readonly investigationId: string | null }, investigation: { readonly ownerId: string }): { readonly investigationId?: string } =>
    investigation.ownerId === principal.id && row.investigationId !== null ? { investigationId: row.investigationId } : {};

  /** An investigation that is no longer theirs is refused as lost access, whatever its new owner does with it afterwards. */
  const deletedByRequester = (principal: Principal, investigation: { readonly ownerId: string; readonly deleted: boolean }): boolean => investigation.deleted && investigation.ownerId === principal.id;

  /** A refused download of a file, on the person's trail: queued, since nothing is handed out either way. */
  async function recordDownloadRefusal(call: { readonly traceId: string; readonly principal: Principal }, row: { readonly format: 'json' | 'csv'; readonly investigationId: string | null }, investigation: { readonly sourceId: string; readonly ownerId: string }, result: 'denied' | 'refused', refusal?: DownloadRefusal): Promise<void> {
    await recordRefusal({ actorId: call.principal.id, actorRole: call.principal.role, action: EXPORT_DOWNLOAD_AUDIT_ACTION, result, sourceId: investigation.sourceId, ...ownedInvestigationOf(call.principal, row, investigation), traceId: call.traceId, detail: { export: { format: row.format, ...(refusal === undefined ? {} : { refusal }) } } });
  }

  /**
   * The source decision for a file's record or its bytes, asked before anything of the row is told or changed: a refusal by the rules of the source stops here, with nothing recorded, expired or read. Any other failure is
   * left to the check that records it.
   */
  async function decisionFirst(principal: Principal, sourceId: string): Promise<{ readonly asked: ReturnType<typeof sourceDecisionOf> }> {
    const asked = Promise.resolve().then(() => sourceDecisionOf(deps.policy, { principal, sourceId }, deps.declaredTypesOf));
    await asked.catch((error: unknown) => {
      if (error instanceof RulesRefusal) throw error;
    });
    return { asked };
  }

  /** What the file's row and the policy alone hold against this person having the bytes of a file of theirs as things stand now; what the file names is not read here. */
  async function judge(principal: Principal, row: ExportRow, investigation: { readonly sourceId: string; readonly ownerId: string }, asked: ReturnType<typeof sourceDecisionOf>): Promise<Refusal | Servable> {
    const deletes = (reason: DownloadRefusal): Refusal => ({ reason, keepsFile: false, result: 'denied' });
    const source = deps.mapping.sources.find((candidate) => candidate.id === investigation.sourceId);
    // an export made before the identity was recorded cannot be shown to come from the source as it is, so it is refused
    if (source === undefined || row.sourceIdentityHash === null || identityHashOf(source) !== row.sourceIdentityHash) return deletes('export-source-changed');

    // whatever the policy throws is answered as one fault: it may not choose this answer
    const { decision, person } = await Promise.resolve()
      .then(async () => ({
        decision: await asked,
        person: await personAnswerOf(deps.policy, principal),
      }))
      .catch(oneFault);
    if (investigation.ownerId !== principal.id) return deletes('access-changed');
    // a decision that could not be made is no loss of access, so it costs no file
    if (undecided(decision) || (decision.allowed && undecided(person))) throw new AppError('INTERNAL_ERROR');
    if (!decision.allowed) return deletes('access-changed');
    // a person who has lost the Export capability since the file was made may not take it
    if (!person.allowed || !person.capabilities.includes('export')) return deletes('export-not-allowed');
    // the version also counts the person's grants, which a grant on another source moves, so what is compared is what this source allows, what is hidden on it included: a file made before that changed may hold a count of it
    if (!sameAllowance(row.policyVersion, decision.policyVersion)) return deletes('access-changed');
    // a file that was not made masked is not handed to a person the policy masks, unless this request asked for its values and that is on record
    if (row.sha256 !== null && !row.masked && decision.maskSensitive && !isRevealPermitted(principal, investigation.sourceId, decision.policyVersion)) {
      // one who may still reveal only did not ask: nothing is handed out, and the file is kept for a request that does
      return { reason: 'access-changed', keepsFile: decision.mayReveal === true, result: 'denied' };
    }
    return { restriction: restrictionOf(decision), policyVersion: decision.policyVersion };
  }

  /**
   * For a person a type is hidden from, everything the file names is read again. Only an element that no longer comes back to them costs the file: where nothing could be checked (the row does not say what the file holds
   * in a readable form, it names more than one check reads, or the source gave no answer) this request is refused and the file is kept.
   */
  async function heldRefusal(call: { readonly traceId: string; readonly principal: Principal; readonly signal?: AbortSignal }, stored: StoredElements | null, sourceId: string, restriction: Restriction, policyVersion: string): Promise<Refusal | undefined> {
    const unchecked: Refusal = { reason: 'access-changed', keepsFile: true, result: 'refused' };
    const held = checkableReferencesOf(deps.references, stored, sourceId);
    if (held === undefined) return unchecked;
    if (namesNothing(held)) return undefined;
    let failure: AppError | undefined;
    const [result] = await checkReferences({
      traceId: call.traceId,
      principal: call.principal,
      sourceId,
      restriction,
      judgedUnder: policyVersion,
      copies: [held],
      ...(call.signal === undefined ? {} : { signal: call.signal }),
      onUnchecked: (error) => {
        failure = error;
      },
    });
    if (failure !== undefined) throw failure;
    return result === 'checked' ? undefined : { reason: 'access-changed', keepsFile: false, result: 'denied' };
  }

  /** A refused download of an audit export, on the person's trail: queued, since nothing is handed out either way. It names no source and no investigation. */
  async function recordAuditRefusal(call: { readonly traceId: string; readonly principal: Principal }, result: 'denied' | 'refused', refusal?: 'access-changed'): Promise<void> {
    await recordRefusal({ actorId: call.principal.id, actorRole: call.principal.role, action: AUDIT_EXPORT_DOWNLOAD_AUDIT_ACTION, result, traceId: call.traceId, detail: { export: { format: 'csv', kind: 'audit-csv', ...(refusal === undefined ? {} : { refusal }) } } });
  }

  async function auditRefusalOf(call: { readonly traceId: string; readonly principal: Principal }, row: ExportRow) {
    if (deps.auditFiles === undefined) throw new AppError('NOT_FOUND');
    return deps.auditFiles(call.principal, row).catch(async (error: unknown) => {
      await recordAuditRefusal(call, 'refused');
      throw error;
    });
  }

  async function auditRecord(call: { readonly traceId: string; readonly principal: Principal }, { row, expiredNow }: { readonly row: ExportRow; readonly expiredNow: boolean }): Promise<ExportRecord> {
    const record = exportRecordOf(row);
    const gone = row.status !== 'ready' || expiredNow;
    // the record of a file that is gone is refused by the same rule as a ready one; a row that never came to hold a file has only its maker's role to ask
    const neverHeld = row.status !== 'ready' && row.heldReferences?.auditExport === undefined && call.principal.role === 'administrator';
    const refusal = neverHeld ? undefined : await auditRefusalOf(call, row);
    if (refusal !== undefined) {
      await recordAuditRefusal(call, refusal.result, refusal.reason);
      throw new AppError('ACCESS_DENIED', { reason: refusal.reason });
    }
    return gone ? { ...record, status: row.status === 'ready' ? 'expired' : record.status, filename: null, sizeBytes: null } : record;
  }

  /** The download of an audit export: judged by the right to what was read, never by reading it again. */
  async function auditDownload(call: { readonly traceId: string; readonly principal: Principal; readonly stillAllowed?: (() => Promise<boolean>) | undefined }, { row, expiredNow }: { readonly row: ExportRow; readonly expiredNow: boolean }): Promise<ExportDownload> {
    const { storageKey, filename } = row;
    if (row.status !== 'ready' || storageKey === null || filename === null) throw new AppError('NOT_FOUND');
    if (expiredNow) {
      await expire(row.id, storageKey);
      throw new AppError('NOT_FOUND');
    }
    const refuse = async (refusal: { readonly reason: 'access-changed'; readonly keepsFile: boolean; readonly result: 'denied' | 'refused' }): Promise<never> => {
      if (!refusal.keepsFile) await expire(row.id, storageKey);
      await recordAuditRefusal(call, refusal.result, refusal.reason);
      throw new AppError('ACCESS_DENIED', { reason: refusal.reason });
    };
    const refusedNow = async (): Promise<void> => {
      const refusal = await auditRefusalOf(call, row);
      if (refusal !== undefined) await refuse(refusal);
      // the person of the request changed: the file is kept, and the next download judges it under the access of then
      if ((await call.stillAllowed?.()) === false) await refuse({ reason: 'access-changed', keepsFile: true, result: 'denied' });
    };

    await refusedNow();
    const bytes = await deps.files.read(storageKey);
    if (bytes === undefined) {
      await deps.store.expireExport(row.id);
      throw new AppError('NOT_FOUND');
    }
    if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
      if (await deps.store.failExport(row.id, 'EXPORT_FAILED', 'ready')) await removeReleasedFile(deps.files, deps.store, storageKey).catch(() => undefined);
      throw new AppError('INTERNAL_ERROR');
    }
    await record({ traceId: call.traceId, principal: call.principal, action: AUDIT_EXPORT_DOWNLOAD_AUDIT_ACTION, detail: { format: 'csv', kind: 'audit-csv' } });
    // again once the event is stored, as its writer can take long
    await refusedNow();
    return { bytes, filename, contentType: 'text/csv; charset=utf-8' };
  }

  /** Why the download of a file would be refused now, asked of the download and of the file's own record alike; a check that ends without an answer is recorded and rejects. */
  async function downloadRefusal(call: { readonly traceId: string; readonly principal: Principal; readonly signal?: AbortSignal }, row: ExportRow & { readonly format: 'json' | 'csv' }, investigation: { readonly sourceId: string; readonly ownerId: string }, asked: ReturnType<typeof sourceDecisionOf>): Promise<Refusal | undefined> {
    const answered = async (): Promise<Refusal | undefined> => {
      const judged = await judge(call.principal, row, investigation, asked);
      if ('reason' in judged) return judged;
      if (judged.restriction === undefined || row.filename === null) return undefined;
      return heldRefusal(call, row.heldReferences, investigation.sourceId, judged.restriction, judged.policyVersion);
    };
    return answered().catch(async (error: unknown) => {
      // the failure that stopped the check is the answer, whatever becomes of its event
      await recordDownloadRefusal(call, row, investigation, 'refused');
      throw error;
    });
  }

  /** A refused download: unless a later request may still have the file, it is deleted and the export expired, and the refusal stands whatever becomes of the event. */
  async function refuseDownload(call: { readonly traceId: string; readonly principal: Principal }, row: ExportRow & { readonly storageKey: string; readonly format: 'json' | 'csv' }, investigation: { readonly sourceId: string; readonly ownerId: string }, { reason, keepsFile, result }: Refusal): Promise<never> {
    if (!keepsFile) await expire(row.id, row.storageKey);
    await recordDownloadRefusal(call, row, investigation, result, reason);
    throw new AppError('ACCESS_DENIED', { reason });
  }

  /** Only for a row that never came to name its file, so the file goes even when the row cannot be marked. */
  async function discard(id: string, storageKey: string | null, errorCode: string): Promise<void> {
    await deps.store.failExport(id, errorCode, 'pending').catch(() => undefined);
    if (storageKey === null) return;
    // the expiry job or a purge may have cleared this row before the file was in place, so the file is queued in case its removal fails
    await deps.store.queueFileCleanup(storageKey).catch(() => undefined);
    await removeReleasedFile(deps.files, deps.store, storageKey).catch(() => undefined);
  }

  /** The summary section for the token of the request, from the export's own reading; every way it cannot be given is the one refusal, before any row or file exists. */
  function renderSummary(call: CreateExportCall & { readonly request: ViewExportRequest }, { policyVersion, restricted }: { readonly policyVersion: string; readonly restricted: boolean }, read: ExportRead): { readonly section: ExportSummary; readonly runId: string; readonly kept: number; readonly dropped: number } {
    const summarizer = deps.summarizer?.();
    const token = call.request.summaryToken;
    if (token === undefined || deps.previewOn !== true || summarizer === undefined || summarizer.renderForExport === undefined || !summarizer.availability().available) throw new AppError('ACCESS_DENIED', { reason: 'summary-refused' });
    const outcome = summarizer.renderForExport({ token, investigationId: call.investigationId, actorId: call.principal.id, policyVersion, restricted, reading: { nodes: [...read.nodes], edges: [...read.edges], unresolved: read.unresolvedCount, omitted: read.omitted, notRetrieved: read.notRetrieved, uncounted: read.uncounted } });
    if (outcome.status !== 'ok') throw new AppError('ACCESS_DENIED', { reason: 'summary-refused' });
    return outcome;
  }

  /** Asked before a file is kept or handed out: the rules of the source may have changed while it was made. */
  async function stillServed(sourceId: string): Promise<void> {
    await deps.declaredTypesOf?.(sourceId).confirmRules?.();
  }

  /** Stores a built file as an export: the row and the audit event commit together after the file is written. A failure known not to have committed fails a row still `pending` and removes the file; one with an unknown outcome leaves both. */
  async function keep(call: CreateExportCall, source: KeptSource, file: KeptFile): Promise<ExportRecord> {
    await stillServed(source.sourceId);
    // a restricted person's download reads every held reference again, so a file that holds more than one check reads could never be handed to them
    const exceeded = file.restricted ? checkLimitPassed(file.named) : undefined;
    if (exceeded !== undefined) throw new AppError('INVALID_REQUEST', { reason: 'export-too-large', maxEntities: MAX_EXPORT_ENTITIES, maxRelationships: MAX_EXPORT_RELATIONSHIPS, maxAggregates: MAX_EXPORT_AGGREGATES, exceeded });
    const id = randomUUID();
    const row = await deps.store.insertExport({ id, investigationId: call.investigationId, requestedBy: call.principal.id, policyVersion: source.policyVersion, sourceIdentityHash: source.sourceIdentityHash, kind: file.kind, format: file.format, retentionDays: source.retentionDays });
    let storageKey: string | null = null;
    let committing = false;
    try {
      if (call.signal?.aborted === true) throw new Error('cancelled');
      const written = await deps.files.write(id, file.bytes);
      storageKey = written.storageKey;
      await stillServed(source.sourceId);
      await deps.store.completeExport(id, { filename: file.filename, storageKey: written.storageKey, sizeBytes: written.sizeBytes, sha256: written.sha256, masked: file.masked, maskedFieldCount: file.maskedFields, heldReferences: rowReferencesOf(deps.references, file.named) }, async (transaction) => {
        // with the row locked, and before the event: a refusal keeps neither, and the file is removed
        await call.beforeWrite?.();
        await record({ traceId: call.traceId, principal: call.principal, sourceId: source.sourceId, investigationId: call.investigationId, action: EXPORT_CREATE_AUDIT_ACTION, detail: file.detail }, transaction);
        committing = true;
      });
    } catch (error) {
      // once the COMMIT is sent, only an answer of ROLLBACK says nothing was stored; otherwise the row may be ready, so it and its file stay, and the expiry task clears a row that stayed pending
      if (committing && !(error instanceof TransactionNotCommittedError && error.rolledBack)) deps.logger.warn({ event: 'export.commit_unknown' }, 'whether the export was stored is not known');
      else await discard(id, storageKey, 'EXPORT_FAILED');
      if (error instanceof AppError) throw error;
      throw new AppError('EXPORT_FAILED');
    }
    const done = await deps.store.readExport(id, call.principal.id);
    return exportRecordOf(done?.row ?? row);
  }

  /** The name the product shows for the source, as the table's Source column shows it: its alias, or its ID when it has none listed. */
  async function sourceNameOf(sourceId: string): Promise<string> {
    return (await deps.store.listSources()).find((row) => row.id === sourceId)?.alias ?? sourceId;
  }

  /** A table request whose references do not fit what the rows are or what the read found: refused whole, recorded through the queue, and named nothing in the error. */
  async function refuseTable(call: CreateExportCall & { readonly request: TableExportRequest }, sourceId: string, refusal: 'support-not-listed' | 'ends-not-matching'): Promise<never> {
    await recordRefusal({ actorId: call.principal.id, actorRole: call.principal.role, action: EXPORT_CREATE_AUDIT_ACTION, result: 'refused', sourceId, investigationId: call.investigationId, traceId: call.traceId, detail: { export: { format: 'csv', kind: 'table-csv', tab: call.request.tab, refusal } } });
    throw new AppError('INVALID_REQUEST');
  }


  /** A table export: the request is checked before anything is read, every row and every reference it needs is read through the gate in one call, and the file is written from that read alone in the request's order. */
  async function createTable(call: CreateExportCall & { readonly request: TableExportRequest }, source: Omit<KeptSource, 'policyVersion' | 'retentionDays'>): Promise<ExportRecord> {
    const { request } = call;
    const { policyVersion, view, masksValues } = await deps.access.requireView({ traceId: call.traceId, principal: call.principal, sourceId: source.sourceId, auditAction: EXPORT_CREATE_AUDIT_ACTION, investigationId: call.investigationId });
    // the columns are planned from this decision, so the file is read under it and kept under its version
    const plannedFrom = { restriction: view.restriction, mask: masksValues(request.mask === true), policyVersion };
    const profile = buildSourceProfile(view.source);
    const columns = checkedTableColumns(request, profile);
    checkSupporting(request);
    const ends = checkEnds(request, profile);
    if (ends === undefined) return refuseTable(call, source.sourceId, 'ends-not-matching');
    await deps.access.require({ traceId: call.traceId, principal: call.principal, sourceId: source.sourceId, auditAction: EXPORT_CREATE_AUDIT_ACTION, investigationId: call.investigationId, rate: 'count' });
    const references = request.tab === 'relationships' ? { entities: ends, ...edgeRefsByKind(request) } : { entities: entityRefsOf(request), edges: request.supporting?.edges ?? [], aggregates: request.supporting?.aggregates ?? [], derived: [] };
    // before the source is read: a file is not built when the days it would be kept cannot be told
    const retentionDays = await deps.retentionDays();
    const read = await deps.reader.read({ traceId: call.traceId, principal: call.principal, sourceId: source.sourceId, ...(request.mask === undefined ? {} : { mask: request.mask }), plannedFrom, ...references, ...(call.signal === undefined ? {} : { signal: call.signal }) });
    // the file is exactly the listed table, so a row or a reference the read did not give back refuses it whole rather than leaving something out
    if (read.omitted || read.unresolved) throw new AppError('INVALID_REQUEST', { reason: 'export-view-changed' });
    // a stored support's ends are known only from its read; one that touches no listed entity stops the request before anything is written, and the refusal names no entity
    if (request.tab === 'entities' && !touchesListed(entityRefsOf(request), read.edges)) return refuseTable(call, source.sourceId, 'support-not-listed');
    const sourceName = await sourceNameOf(source.sourceId);
    const exportedAt = now();
    const facts = { requested: plannedFrom.mask, restricted: view.restriction !== undefined };
    const built = request.tab === 'entities' ? entitiesFile(request, read, facts, columns, profile, sourceName, exportedAt) : relationshipsFile(request, read, facts, columns, profile, sourceName, exportedAt);
    // the ends the browser named only batch the read or pick out the loaded ones: the relationships as read decide them, and any difference stops the request before anything is written
    if (built === undefined) return refuseTable(call, source.sourceId, 'ends-not-matching');
    return keep(call, { ...source, policyVersion, retentionDays }, {
      kind: 'table-csv',
      format: 'csv',
      bytes: built.bytes,
      filename: tableExportFilename(exportedAt),
      masked: plannedFrom.mask,
      maskedFields: read.maskedFields,
      named: request.tab === 'relationships' ? namedElementsOf(read.nodes, read.edges, { supports: false }) : namedByEntityTable(read.nodes, read.edges),
      restricted: facts.restricted,
      detail: { format: 'csv', kind: 'table-csv', tab: request.tab, rows: built.rows, columns: columns.length, entities: read.nodes.length, relationships: read.edges.length, maskedFields: read.maskedFields },
    });
  }

  return {
    async create(call) {
      const stored = await deps.store.readInvestigation(call.investigationId, call.principal.id);
      if (stored === undefined) throw new AppError('NOT_FOUND');
      const changed = sourceChangedRefusal(sourceStateOf(deps.mapping, stored.investigation));
      if (changed !== undefined) throw changed;
      const sourceId = stored.investigation.sourceId;
      const { request } = call;
      if (request.kind === 'table-csv') return createTable({ ...call, request }, { sourceId, sourceIdentityHash: stored.investigation.sourceIdentityHash });
      const { policyVersion, view, masksValues } = await deps.access.requireView({ traceId: call.traceId, principal: call.principal, sourceId, auditAction: EXPORT_CREATE_AUDIT_ACTION, investigationId: call.investigationId, rate: 'count' });
      // every read of the file is held to this view, masking and version, and the file says and keeps what it was read with
      const plannedFrom = { restriction: view.restriction, mask: masksValues(request.mask === true), policyVersion };

      const { format } = request;
      // before the source is read, as for a table; a picture is drawn by the browser and keeps no file
      const retentionDays = format === 'png' ? 0 : await deps.retentionDays();
      const read = await deps.reader.read({ traceId: call.traceId, principal: call.principal, sourceId, ...(request.mask === undefined ? {} : { mask: request.mask }), plannedFrom, entities: request.entities, edges: request.edges, aggregates: request.aggregates, derived: request.derived, ...(call.signal === undefined ? {} : { signal: call.signal }) });

      const exportedAt = now();
      const facts = { requested: plannedFrom.mask, restricted: view.restriction !== undefined };
      if (format === 'png') {
        // the browser draws from its own view, so a view in which the read left something out would show more than a file would
        if (read.omitted || read.unresolved) throw new AppError('INVALID_REQUEST', { reason: 'export-view-changed' });
        const header = exportHeaderOf({ source: sourceId, exportedAt, shown: read.nodes.length, notRetrieved: read.notRetrieved, uncounted: read.uncounted, maskedFields: read.maskedFields, requested: plannedFrom.mask, omitted: false });
        await stillServed(sourceId);
        // looked at before the event: the picture is drawn only if this answer leaves, so no event may say it was made for a person who changed
        await call.beforeWrite?.();
        await record({ traceId: call.traceId, principal: call.principal, sourceId, investigationId: call.investigationId, action: EXPORT_CREATE_AUDIT_ACTION, detail: { format, entities: read.nodes.length, relationships: read.edges.length, maskedFields: read.maskedFields } });
        return { format, filename: exportFilename(format, exportedAt), header };
      }
      let included: ReturnType<typeof renderSummary> | undefined;
      let switchedOff = false;
      const lookAtSwitch = async (): Promise<void> => {
        switchedOff = call.summaryStillOn !== undefined && !(await call.summaryStillOn());
        if (switchedOff) throw new AppError('ACCESS_DENIED', { reason: 'summary-refused' });
      };
      // the refusal says nothing of which check failed
      const recordSummaryRefused = (error: unknown): Promise<void> => recordRefusal({ actorId: call.principal.id, actorRole: call.principal.role, action: EXPORT_CREATE_AUDIT_ACTION, result: error instanceof AppError && error.code === 'ACCESS_DENIED' ? 'denied' : 'refused', sourceId, investigationId: call.investigationId, traceId: call.traceId, detail: { export: { format, refusal: 'summary-refused' } } });
      if (request.summaryToken !== undefined) {
        try {
          await lookAtSwitch();
          included = renderSummary({ ...call, request }, { policyVersion, restricted: facts.restricted }, read);
        } catch (error) {
          await recordSummaryRefused(error);
          throw error;
        }
      }
      const held: CreateExportCall = included === undefined ? call : { ...call, beforeWrite: async () => {
        await call.beforeWrite?.();
        await lookAtSwitch();
      } };
      const kept = keep(held, { sourceId, sourceIdentityHash: stored.investigation.sourceIdentityHash, policyVersion, retentionDays }, {
        kind: 'view',
        format,
        bytes: exportBytesOf(format, sourceId, exportedAt, facts, read, included?.section),
        filename: exportFilename(format, exportedAt),
        masked: plannedFrom.mask,
        maskedFields: read.maskedFields,
        // only the JSON file writes the supports a derived relationship was made from
        named: namedElementsOf(read.nodes, read.edges, { supports: format === 'json' }),
        restricted: facts.restricted,
        detail: { format, entities: read.nodes.length, relationships: read.edges.length, maskedFields: read.maskedFields, ...(included === undefined ? {} : { summary: { runId: included.runId, kept: included.kept, dropped: included.dropped } }) },
      });
      return kept.catch(async (error: unknown) => {
        if (switchedOff) await recordSummaryRefused(error);
        throw error;
      });
    },

    async get(call) {
      if (!UUID.test(call.id)) throw new AppError('NOT_FOUND');
      const found = await deps.store.readExport(call.id, call.principal.id);
      if (found?.row.kind === 'audit-csv') return auditRecord(call, found);
      if (found === undefined || found.investigation === undefined || deletedByRequester(call.principal, found.investigation)) throw new AppError('NOT_FOUND');
      const { row, investigation } = found;
      const { asked } = await decisionFirst(call.principal, investigation.sourceId);
      const record = exportRecordOf(row);
      // a download of anything but a ready, unexpired file is NOT_FOUND, so its record names no file
      if (row.status !== 'ready' || found.expiredNow) {
        await asked.catch(oneFault);
        return { ...record, status: row.status === 'ready' ? 'expired' : record.status, filename: null, sizeBytes: null };
      }
      // its name and size are not told to a person its download would be refused; only a download deletes or expires
      const refusal = await downloadRefusal(call, { ...row, format: record.format }, investigation, asked);
      if (refusal === undefined) return record;
      await recordDownloadRefusal(call, { ...record, investigationId: row.investigationId }, investigation, refusal.result, refusal.reason);
      throw new AppError('ACCESS_DENIED', { reason: refusal.reason });
    },

    async showsFile(call, under) {
      const found = await deps.store.readExport(call.id, call.principal.id);
      if (found?.investigation === undefined) return false;
      return (await heldRefusal(call, found.row.heldReferences, found.investigation.sourceId, under.restriction, under.policyVersion)) === undefined;
    },

    async download(call) {
      if (!UUID.test(call.id)) throw new AppError('NOT_FOUND');
      const found = await deps.store.readExport(call.id, call.principal.id);
      if (found?.row.kind === 'audit-csv') return auditDownload(call, found);
      if (found === undefined || found.investigation === undefined || deletedByRequester(call.principal, found.investigation)) throw new AppError('NOT_FOUND');
      const { row, investigation } = found;
      if (row.status !== 'ready' || row.storageKey === null || row.filename === null || (row.format !== 'json' && row.format !== 'csv')) throw new AppError('NOT_FOUND');
      // asked before anything of the row can change, so that a process with other rules than the recorded ones expires and refuses nothing
      const { asked } = await decisionFirst(call.principal, investigation.sourceId);
      // a person without the grant learns nothing of the rules, as everywhere; a decision that could not be made still asks
      const decided = await asked.catch(() => undefined);
      if (decided === undefined || decided.allowed || decided.reason !== 'no-grant') await deps.declaredTypesOf?.(investigation.sourceId).confirmAbsent?.();
      if (found.expiredNow) {
        await expire(row.id, row.storageKey);
        throw new AppError('NOT_FOUND');
      }

      const refusable = { ...row, storageKey: row.storageKey, format: row.format };
      const refusal = await downloadRefusal(call, refusable, investigation, asked);
      if (refusal !== undefined) return refuseDownload(call, refusable, investigation, refusal);

      const bytes = await deps.files.read(row.storageKey);
      if (bytes === undefined) {
        await deps.store.expireExport(row.id);
        throw new AppError('NOT_FOUND');
      }
      if (createHash('sha256').update(bytes).digest('hex') !== row.sha256) {
        if (await deps.store.failExport(row.id, 'EXPORT_FAILED', 'ready')) await removeReleasedFile(deps.files, deps.store, row.storageKey).catch(() => undefined);
        throw new AppError('INTERNAL_ERROR');
      }
      // looked at before the event that says the file is given, and again once that is stored, as its writer can take long.
      // The file is kept: the change may be on another source, and the next download judges it under the access of then
      const changedMidway: Refusal = { reason: 'access-changed', keepsFile: true, result: 'denied' };
      if ((await call.stillAllowed?.()) === false) return refuseDownload(call, refusable, investigation, changedMidway);
      await record({ traceId: call.traceId, principal: call.principal, sourceId: investigation.sourceId, ...ownedInvestigationOf(call.principal, row, investigation), action: EXPORT_DOWNLOAD_AUDIT_ACTION, detail: { format: row.format } });
      // the file leaves only while the person's access is still what it was
      if ((await call.stillAllowed?.()) === false) return refuseDownload(call, refusable, investigation, changedMidway);
      return { bytes, filename: row.filename, contentType: contentTypeOf(row.kind === 'table-csv' ? 'table-csv' : 'view', row.format) };
    },
  };
}
