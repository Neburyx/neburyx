import { MAX_READ_REFS, type ElementRefs, type ElementsScope, type SourceElementsScope, type SummaryReading } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { isKeyed, type MappingModel } from '../mapping/model.js';
import type { PlannedFrom } from '../gate/types.js';
import { namesOfView } from '../registry/route-catalogs.js';
import type { ShownReader } from '../exports/shown-reader.js';
import type { SourceAccess } from '../investigations/source-access.js';
import { sourceChangedRefusal } from '../investigations/read-only.js';
import type { InvestigationService } from '../investigations/investigation-service.js';
import type { Principal } from '../seams/seams.js';

/** The action a refusal of a read is audited under when the route that reads names none: that of the read by references the reads inside it belong to. */
export const SOURCE_READ_AUDIT_ACTION = 'graph.read_refs';

interface ElementsReaderDeps {
  /** The reader the exports use: it reads through the gate in chunks under one deadline, leaves out what the person may not export and counts what is not yet retrieved from the cached degree previews. */
  readonly shownReader: ShownReader;
  readonly investigations: Pick<InvestigationService, 'stored'>;
  /** Counts the click as one request of the person on the source: the reader's chunks do not count again. */
  readonly access: Pick<SourceAccess, 'require'>;
  readonly principal: Principal;
  readonly traceId: string;
  readonly signal: AbortSignal;
  /** The action a refusal is audited under: the route's own. */
  readonly auditAction?: string;
}

async function investigationOf(investigations: ElementsReaderDeps['investigations'], principal: Principal, investigationId: string, sourceId: string): Promise<void> {
  const { investigation } = await investigations.stored({ id: investigationId, principal });
  if (investigation.sourceId !== sourceId) throw new AppError('NOT_FOUND');
  const changed = sourceChangedRefusal(investigation.sourceState);
  if (changed !== undefined) throw changed;
}

/** Whether the investigation is the caller's and for the source, and the source is as the investigation left it: a read that finds otherwise rejects as every reader of an investigation does. */
export function createInvestigationCheck(deps: Pick<ElementsReaderDeps, 'investigations' | 'principal'>): (investigationId: string, sourceId: string) => Promise<void> {
  return (investigationId, sourceId) => investigationOf(deps.investigations, deps.principal, investigationId, sourceId);
}

/** The identity of the source of the caller's investigation as the application holds it now, after the checks of `createInvestigationCheck`: what a pack recorded at capture is compared with. */
export function createInvestigationIdentity(deps: Pick<ElementsReaderDeps, 'investigations' | 'principal'> & { readonly sourceIdentityHash: (sourceId: string) => string }): (investigationId: string, sourceId: string) => Promise<string> {
  return async (investigationId, sourceId) => {
    await investigationOf(deps.investigations, deps.principal, investigationId, sourceId);
    return deps.sourceIdentityHash(sourceId);
  };
}

/**
 * Reads the elements of a view of an investigation again through the shown reader of the exports, for the investigation of a person whose source is as the investigation left it. The kinds of reference the
 * reader takes are the four a request holds; what the person may not export is not returned, and `omitted` says so. One decision governs the whole reading, and `readUnder` reports it: a batch read after it
 * changed is refused as `CONFLICT`.
 */
export function createElementsReader(deps: Omit<ElementsReaderDeps, 'access'> & { readonly access: Pick<SourceAccess, 'requireView'>; readonly mapping: MappingModel }): (scope: ElementsScope, refs: ElementRefs) => Promise<SummaryReading> {
  return async (scope, refs) => {
    await investigationOf(deps.investigations, deps.principal, scope.investigationId, scope.sourceId);
    const { view, policyVersion, masksValues } = await deps.access.requireView({ traceId: deps.traceId, principal: deps.principal, sourceId: scope.sourceId, auditAction: deps.auditAction ?? SOURCE_READ_AUDIT_ACTION, rate: 'count' });
    const reading = await shownThrough(deps, scope, refs, { restriction: view.restriction, mask: masksValues(scope.mask), policyVersion });
    const source = deps.mapping.sources.find((candidate) => candidate.id === scope.sourceId);
    if (source === undefined) throw new AppError('NOT_FOUND');
    return { ...reading, readUnder: { policyVersion, ...namesOfView(source, view) } };
  };
}

/**
 * The same reader for a route that has no investigation (Ask's): it reads the elements of a source for the person through the shown reader, with the mask, the export rule and the counts of `createElementsReader`, counts the call once
 * against the person's rate on the source, and refuses a source the person may not read as `NOT_FOUND`. More than `MAX_READ_REFS` references of a kind is refused as `INVALID_REQUEST` before anything is read.
 */
export function createSourceElementsReader(deps: Omit<ElementsReaderDeps, 'investigations' | 'access'> & { readonly access: Pick<SourceAccess, 'require' | 'requireView'> }): (scope: SourceElementsScope, refs: ElementRefs) => Promise<SummaryReading> {
  const auditAction = deps.auditAction ?? SOURCE_READ_AUDIT_ACTION;
  const read = readThrough(deps, auditAction);
  /** Which entity types of the source are keyed for this person: a type they may not see is one the source does not declare, keyed or not. */
  const keyedTypesOf = async (sourceId: string): Promise<(entityType: string) => boolean> => {
    const { view } = await deps.access.requireView({ traceId: deps.traceId, principal: deps.principal, sourceId, auditAction });
    const keyed = new Set(view.source.entities.filter((entity) => isKeyed(entity)).map((entity) => entity.type));
    return (entityType) => keyed.has(entityType);
  };
  return async (scope, refs) => {
    if ([refs.entities, refs.edges, refs.aggregates, refs.derived].some((kind) => kind.length > MAX_READ_REFS)) throw new AppError('INVALID_REQUEST');
    // the identifier of an element of a keyed type is a token the server made, never the value: a value that was typed for such a type cannot be looked up, so it is left out of the read and the answer says so (`omitted`), as it does for what the person may not see
    const keyed = refs.entities.length === 0 ? () => false : await keyedTypesOf(scope.sourceId);
    const readable = refs.entities.filter((ref) => ref.sourceId !== scope.sourceId || !keyed(ref.entityType));
    if (readable.length === refs.entities.length) return read(scope, refs);
    const reading = readable.length + refs.edges.length + refs.aggregates.length + refs.derived.length === 0 ? undefined : await read(scope, { ...refs, entities: readable });
    return { ...(reading ?? { nodes: [], edges: [], unresolved: 0, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 }), unresolved: (reading?.unresolved ?? 0) + (refs.entities.length - readable.length), omitted: true };
  };
}

function readThrough(deps: Omit<ElementsReaderDeps, 'investigations'>, auditAction: string): (scope: SourceElementsScope, refs: ElementRefs) => Promise<SummaryReading> {
  return async (scope, refs) => {
    await deps.access.require({ traceId: deps.traceId, principal: deps.principal, sourceId: scope.sourceId, auditAction, rate: 'count' });
    return shownThrough(deps, scope, refs);
  };
}

async function shownThrough(deps: Pick<ElementsReaderDeps, 'shownReader' | 'principal' | 'traceId' | 'signal'>, scope: SourceElementsScope, refs: ElementRefs, plannedFrom?: PlannedFrom & { readonly mask: boolean }): Promise<SummaryReading> {
  const read = await deps.shownReader.read({ traceId: deps.traceId, principal: deps.principal, sourceId: scope.sourceId, mask: scope.mask, signal: scope.signal === undefined ? deps.signal : AbortSignal.any([deps.signal, scope.signal]), entities: refs.entities, edges: refs.edges, aggregates: refs.aggregates, derived: refs.derived, ...(plannedFrom === undefined ? {} : { plannedFrom }) });
  return { nodes: [...read.nodes], edges: [...read.edges], unresolved: read.unresolvedCount, omitted: read.omitted, notRetrieved: read.notRetrieved, uncounted: read.uncounted };
}
