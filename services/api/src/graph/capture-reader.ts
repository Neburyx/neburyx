import type { CapturedEdgeEvidence, CapturedRead, CapturedView, ElementRefs, ElementsScope } from '@neburyx/contracts';
import { AppError, RequestCancelled, RulesRefusal } from '../errors.js';
import { viewChanged } from '../gate/planned-from.js';
import type { Clock } from '../gate/types.js';
import { createReadLog, ReadLogFull, type ReadLogEntry } from '../gate/read-log.js';
import { namedElementsOf } from '../exports/held-references.js';
import { DEFAULT_SHOWN_LIMITS, type ShownReader } from '../exports/shown-reader.js';
import { unknownCount, withoutMemberCounts } from '../exports/unlisted-figures.js';
import type { SourceAccess } from '../investigations/source-access.js';
import { checkLimitPassed } from '../investigations/visible-items.js';
import { sourceChangedRefusal } from '../investigations/read-only.js';
import type { InvestigationService } from '../investigations/investigation-service.js';
import type { SourceModel } from '../mapping/model.js';
import type { Principal } from '../seams/seams.js';

/** The action a refusal of a capture's read is audited under: the action of the read by references the reads inside it belong to. */
const CAPTURE_READ_AUDIT_ACTION = 'graph.read_refs';
const UNKNOWN_VERSION = 'unknown';

interface CaptureReaderDeps {
  /** The reader the exports use, with its own three limits (not the lifted ones of the summary). */
  readonly shownReader: ShownReader;
  readonly investigations: Pick<InvestigationService, 'stored'>;
  /** Counts the capture as one request of the person on the source (the reader's chunks do not count again) and tells what its reads are planned from. */
  readonly access: Pick<SourceAccess, 'requireView'>;
  /** The configured database of a source, for a capture whose reads gave none. */
  readonly databaseOf: (sourceId: string) => string | undefined;
  readonly clock: Clock;
  /** The identity of a source as the application holds it now: read before the reads and after them, and each read must have run under the same. */
  readonly sourceIdentityHash: (sourceId: string) => string;
  readonly principal: Principal;
  readonly traceId: string;
  readonly signal: AbortSignal;
}

const readOf = (entry: ReadLogEntry): CapturedRead => ({ templateId: entry.templateId, templateVersion: entry.templateVersion, templateSha256: entry.templateSha256, params: entry.params, completedAt: entry.completedAt, partial: entry.partial });

/** A read of the reading that found the person's view or masking changed, under whatever policy version. */
const isViewChange = (error: unknown): boolean => error instanceof AppError && error.code === 'CONFLICT' && (error.details as { readonly reason?: string } | undefined)?.reason === 'read-access-changed';

export const sourceDatabaseOf = (sources: readonly SourceModel[]) => (sourceId: string): string | undefined => sources.find((source) => source.id === sourceId)?.database;

/**
 * Reads a view of an investigation again through the shown reader of the exports for a capture: the investigation must be the person's and its source as it was left; a view over the three limits is
 * refused before any read (`pack-too-large`); an item that no longer resolves, or that the person may not export, refuses the capture (`export-view-changed`) so that a pack never holds less than the view
 * it was asked for. The answer holds the reads that were made, the capture window and where the reads ran.
 */
export function createCaptureReader(deps: CaptureReaderDeps): (scope: ElementsScope, refs: ElementRefs) => Promise<CapturedView> {
  return async (scope, refs) => {
    const { investigation } = await deps.investigations.stored({ id: scope.investigationId, principal: deps.principal });
    if (investigation.sourceId !== scope.sourceId) throw new AppError('NOT_FOUND');
    const changed = sourceChangedRefusal(investigation.sourceState);
    if (changed !== undefined) throw changed;
    const asked = { traceId: deps.traceId, principal: deps.principal, sourceId: scope.sourceId, auditAction: CAPTURE_READ_AUDIT_ACTION };
    const decided = await deps.access.requireView({ ...asked, rate: 'count' });
    const { policyVersion } = decided;
    const plannedFrom = { restriction: decided.view.restriction, mask: decided.masksValues(scope.mask === true), policyVersion };
    /** Whether the decision is still the one the capture was planned from; one that cannot be had any more is not. */
    const stillHeld = async (): Promise<boolean> => {
      const now = await deps.access.requireView(asked).catch((error: unknown) => {
        if (error instanceof RulesRefusal) throw error;
        return undefined;
      });
      return now !== undefined && !viewChanged(plannedFrom, { restriction: now.view.restriction, mask: now.masksValues(scope.mask === true), policyVersion: now.policyVersion });
    };
    const sourceIdentityHash = deps.sourceIdentityHash(scope.sourceId);
    const readLog = createReadLog();
    const evidence: CapturedEdgeEvidence[] = [];
    const from = new Date(deps.clock()).toISOString();
    let read;
    try {
      read = await deps.shownReader.read({
        traceId: deps.traceId,
        principal: deps.principal,
        sourceId: scope.sourceId,
        mask: scope.mask,
        plannedFrom,
        signal: scope.signal === undefined ? deps.signal : AbortSignal.any([deps.signal, scope.signal]),
        readLog,
        evidenceStates: (state) => void evidence.push(state),
        tooLargeReason: 'pack-too-large',
        ...refs,
      });
    } catch (error) {
      if (error instanceof RulesRefusal) throw error;
      // the binding is judged first here too: a read refused because the decision changed under the capture is a changed binding
      if (!(error instanceof RequestCancelled) && (isViewChange(error) || !(await stillHeld()))) throw new AppError('CONFLICT', { reason: 'pack-binding-changed' });
      if (error instanceof ReadLogFull) {
        throw new AppError('INVALID_REQUEST', { reason: 'pack-too-large', maxEntities: DEFAULT_SHOWN_LIMITS.maxEntities, maxRelationships: DEFAULT_SHOWN_LIMITS.maxRelationships, maxAggregates: DEFAULT_SHOWN_LIMITS.maxAggregates, exceeded: 'aggregates' });
      }
      throw error;
    }
    const to = new Date(deps.clock()).toISOString();
    // the binding is judged first: a view that lost an item because the policy changed is a changed binding, not a changed view
    const entries = readLog.entries();
    const bound = entries.every((entry) => entry.policyVersion === policyVersion && entry.sourceIdentityHash === sourceIdentityHash);
    if (!bound || !(await stillHeld()) || deps.sourceIdentityHash(scope.sourceId) !== sourceIdentityHash) throw new AppError('CONFLICT', { reason: 'pack-binding-changed' });
    if (read.omitted || read.unresolved) throw new AppError('INVALID_REQUEST', { reason: 'export-view-changed' });
    const contexts = entries.flatMap((entry) => (entry.readContext === undefined ? [] : [entry.readContext]));
    const database = contexts[0]?.database ?? deps.databaseOf(scope.sourceId);
    if (database === undefined) throw new AppError('INTERNAL_ERROR');
    // a pack for a person a type is hidden from states no number of what it does not list, one that is zero included
    const restricted = plannedFrom.restriction !== undefined;
    // every opening of their pack reads what it names again, so one that names more than a check reads could never be opened
    const exceeded = restricted ? checkLimitPassed(namedElementsOf(read.nodes, read.edges, { supports: true })) : undefined;
    if (exceeded !== undefined) {
      throw new AppError('INVALID_REQUEST', { reason: 'pack-too-large', maxEntities: DEFAULT_SHOWN_LIMITS.maxEntities, maxRelationships: DEFAULT_SHOWN_LIMITS.maxRelationships, maxAggregates: DEFAULT_SHOWN_LIMITS.maxAggregates, exceeded });
    }
    return {
      reading: { nodes: [...read.nodes], edges: [...(restricted ? withoutMemberCounts(read.edges) : read.edges)], notRetrieved: restricted ? unknownCount(read.notRetrieved) : read.notRetrieved, uncounted: read.uncounted },
      maskedFields: read.maskedFields,
      masked: plannedFrom.mask,
      restricted,
      window: { from, to },
      database,
      serverVersion: contexts.map((context) => context.serverVersion).find((version) => version !== UNKNOWN_VERSION) ?? UNKNOWN_VERSION,
      bookmarks: [...new Set(contexts.flatMap((context) => context.bookmarks))],
      reads: entries.map(readOf),
      policyVersion,
      sourceIdentityHash,
      evidence,
    };
  };
}
