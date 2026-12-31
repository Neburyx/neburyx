import { type InvestigationSave, type AuditTransaction, type ChatInvestigation, CHAT_INVESTIGATION_IDS_MAX, AI_NOTES_MAX_ENTRIES, AI_NOTES_MAX_SENTENCES, DEFAULT_INVESTIGATION_LIST_LIMIT, MAX_DRAFT_DOCUMENT_BYTES, MAX_INVESTIGATION_LIST_LIMIT, investigationResponseSchema, layoutDocumentSchema, MAX_TITLE_LENGTH, queryContextDocumentSchema, type AiNotesAppended, type AiNotesEntryInput, type AiNotesRead, type GraphNode, type Investigation, type InvestigationListResponse, type DraftWriteRequest, type DraftWriteResponse, type InvestigationResponse, type InvestigationSourceState, type MappingChange, type ReferenceOpenRequest, type OpenDraft, type OpenInvestigationResponse, type RenameResponse, type StatusChangeResponse, type DeleteInvestigationResponse, type Investigation as InvestigationShown } from '@neburyx/contracts';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { markFields, type AccessMark } from '../identity/access-tag.js';
import { narrowedSince } from '../identity/saved-access.js';
import { decodeStored } from '../reference/stored-text.js';
import { viewChanged } from '../gate/planned-from.js';
import type { PlannedFrom } from '../gate/types.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { AlikeFor, InvestigationRow, InvestigationStore, LibraryReader, ListedInvestigation, StoredInvestigation } from '../db/investigations-repository.js';
import type { ViewStore } from '../db/views-repository.js';
import type { EntityReader } from '../entities/entity-reader.js';
import { uuidv7 } from '../identity/uuid.js';
import { canonicalText } from '../mapping/hash.js';
import { isKeyed, type EntityModel, type MappingModel, type SourceModel } from '../mapping/model.js';
import { isStorableText, storableOf } from '../reference/well-formed.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import type { GrantHeld, SourceAccess } from './source-access.js';
import type { Restriction } from '../mapping/narrow.js';
import { reviewedFilters, unmappedItemsOf } from './mapping-change.js';
import { restrictedViewFor, WITHHELD_TITLE, type RestrictedView } from './restricted-view.js';
import { alikeFor, answeredSave } from './shown-save.js';
import { checkCostOf, onlySeen, ranOutOfTime, startOf, type Documents, type SeenCall, type StillSeen } from './visible-items.js';
import { asKept, type DraftBasis } from './draft-basis.js';
import { keepLeftOut } from './left-out.js';
import type { StoredReferences } from './stored-references.js';
import { withheldOf } from './withheld-rows.js';
import { readOnlyRefusal, readOnlyStatusOf, sourceChangedError, sourceChangedRefusal } from './read-only.js';
import { auditActionOf } from './status-change.js';
import { contentHashOf, defaultTitle, initialDraftDocuments } from './draft.js';
import type { ListPosition } from '../db/investigations-repository.js';
import type { DeletedRetention } from '../settings/day-retention.js';
import type { ChatsAtClose } from '../settings/thread-retention.js';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface OpenCall extends ChangeCall {
  readonly traceId: string;
  readonly principal: Principal;
  /** The entity is already a reference: the route turns a raw value into one before the service runs. */
  readonly request: ReferenceOpenRequest;
  /** Aborted when the client gives up the request. */
  readonly signal?: AbortSignal;
}

interface OpenAnswer {
  readonly created: boolean;
  readonly body: OpenInvestigationResponse;
}

/** Every member that answers or changes one saved investigation asks, after the investigation is found to be the caller's and before anything else of it is looked at, whether they still hold the grant on its source: without it, `NOT_FOUND`. */
/** A call of a change to an investigation or its views. */
export interface ChangeCall {
  /** Asked inside the write's transaction, after its locks and right before it commits: one that rejects leaves nothing changed. */
  readonly beforeWrite?: (() => Promise<void>) | undefined;
}

export interface InvestigationService {
  open(call: OpenCall): Promise<OpenAnswer>;
  /** `signal` is aborted when the client gives up the request, which ends the check of a restricted person's draft. */
  read(call: { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly signal?: AbortSignal }): Promise<InvestigationResponse>;
  /** `read` without asking the grant, for a reader that asks the source itself before it reads or answers anything of it. Never answered to a client. */
  stored(call: { readonly id: string; readonly principal: Principal }): Promise<InvestigationResponse>;
  /** A stored investigation answered under this reader's access, whoever owns it, as `read` answers its owner. The caller has decided that the reader may see it. */
  answerFor(call: { readonly traceId: string; readonly principal: Principal; readonly stored: StoredInvestigation; readonly held: GrantHeld; readonly signal?: AbortSignal }): Promise<InvestigationResponse>;
  /** A page of the caller's investigations of one status, newest edit first. A `limit` of 0 is `INVALID_REQUEST`; above the maximum it is `QUERY_BUDGET_EXCEEDED`; a cursor that was not made for this caller and these filters is `CURSOR_INVALIDATED`. */
  list(call: InvestigationListCall): Promise<InvestigationListResponse>;
  /** Names the investigations among `ids` (at most `CHAT_INVESTIGATION_IDS_MAX`) that this caller's list shows, each as the list shows it; any other id is left out. More ids than the maximum throws, since only a route's own bug can ask for them. */
  named(call: { readonly principal: Principal; readonly ids: readonly string[] }): Promise<ChatInvestigation[]>;
  /** Title, REF and source of the caller's own investigations among the ids, of any status, whose source the caller may read and is as the investigation left it; nothing for any other id. */
  labelled(call: { readonly principal: Principal; readonly ids: readonly string[] }): Promise<{ id: string; title: string; caseRef: string | null; sourceId: string }[]>;
  /** Replaces the caller's draft when `expectedVersion` is the draft's version; `CONFLICTED_VIEW_VERSION` when it is not. */
  saveDraft(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedVersion: number; readonly draft: DraftWriteRequest }): Promise<DraftWriteResponse>;
  /** Adds an entry to the AI notes of the caller's draft; a token id already stored changes nothing, `CONFLICTED_VIEW_VERSION` for a stale version, `INVALID_REQUEST` with `ai-notes-full` or `ai-notes-entry-too-large` for a list or an entry over its bounds, and the refusals of a draft write for a closed, archived or source-changed investigation. */
  appendAiNotes(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedVersion: number; readonly entry: AiNotesEntryInput; readonly maxRefs: number }): Promise<AiNotesAppended>;
  /** Resolves when the caller's draft may be written, and refuses as a draft write does; nothing is written. */
  checkAiNotesWrite(call: { readonly traceId: string; readonly id: string; readonly principal: Principal }): Promise<void>;
  /** The AI notes of the caller's draft with the draft's version and save state; `NOT_FOUND` for an investigation that is not the caller's. */
  readAiNotes(call: { readonly traceId: string; readonly id: string; readonly principal: Principal }): Promise<AiNotesRead>;
  /** Stores the title as typed when `expectedVersion` is the investigation's version; a closed or archived investigation is refused first. */
  rename(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedVersion: number; readonly title: string }): Promise<RenameResponse>;
  /** Closes, archives or reopens the investigation, with one audit event inside the transaction, so a sink that rejects it leaves nothing written and the call answers `AUDIT_UNAVAILABLE`. */
  changeStatus(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedVersion: number; readonly status: InvestigationShown['status'] }): Promise<StatusChangeResponse>;
  /** Deletes the investigation, whatever its status, when `expectedVersion` is its version, restorable until the answer's `purgeAfter`; with one audit event inside the transaction, so a sink that rejects it leaves nothing written and the call answers `AUDIT_UNAVAILABLE`. An investigation that is not the caller's, unknown or already deleted is `NOT_FOUND`. */
  delete(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedVersion: number }): Promise<DeleteInvestigationResponse>;
  /** Restores a deleted investigation that has not reached its purge date, when `expectedVersion` is its version, and answers it as `read` does, with one audit event inside the transaction, so a sink that rejects it leaves the investigation deleted and the call answers `AUDIT_UNAVAILABLE`. One that is not deleted, is past `purge_after` or is not the caller's is `NOT_FOUND`. */
  restore(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedVersion: number; readonly signal?: AbortSignal }): Promise<InvestigationResponse>;
}

export interface InvestigationListCall {
  readonly principal: Principal;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly status?: InvestigationShown['status'] | undefined;
  /** Lists the caller's deleted investigations that can still be restored; a `status` is then refused. */
  readonly deleted?: boolean | undefined;
  readonly sourceId?: string | undefined;
  readonly text?: string | undefined;
}

const LIST_TARGET = 'GET /v1/investigations';
const DELETED_LIST_SORT = 'deleted-desc';
export const LIST_SORT = 'last-edited-desc';
export const listPositionSchema = z.strictObject({ editedKey: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), id: z.string().regex(UUID) });

export interface InvestigationServiceDeps {
  readonly cursors: CursorCodec;
  readonly store: InvestigationStore & Pick<ViewStore, 'readNamedViewDocuments'>;
  readonly entities: EntityReader;
  readonly mapping: MappingModel;
  readonly retention: DeletedRetention;
  /** What a close does with the assistant's chats. */
  readonly chats: ChatsAtClose;
  readonly access: SourceAccess;
  /** Converts the IDs a stored investigation holds to the references the API returns now. */
  readonly references: StoredReferences;
  readonly audit: AuditSink;
  /** Reads stored items again through the gate, for a person something is hidden from. */
  readonly visible: (call: SeenCall) => Promise<readonly StillSeen[]>;
  /** What a signed-in person's draft was read as, which their save must match. */
  readonly basis: DraftBasis;
}

/** What it takes to check stored work for a person something is hidden from. */
interface Restricted {
  readonly restriction: Restriction;
  readonly traceId: string;
}

const restrictedBy = ({ restriction }: GrantHeld, traceId: string): Restricted | undefined => (restriction === undefined ? undefined : { restriction, traceId });

export function sourceStateOf(mapping: MappingModel, row: InvestigationRow): InvestigationSourceState {
  const source = mapping.sources.find((candidate) => candidate.id === row.sourceId);
  if (source === undefined) return 'removed';
  return identityHashOf(source) === row.sourceIdentityHash ? 'available' : 'repointed';
}

/**
 * A generated title as a person with a restriction is given it. The stored one holds what the title of its type named when it was made, which may be a number of relationships, so it is made again from the
 * type's name and, for a type that is not keyed, the stable ID. None for a person with no restriction, whose stored title stands.
 */
function remadeTitle(restricted: RestrictedView | undefined, start: NonNullable<Investigation['startingEntity']> | null): string | undefined {
  const type = restricted?.source.entities.find((candidate) => candidate.type === start?.entityType);
  if (type === undefined || start === null) return undefined;
  const name = type.display.name ?? type.label;
  return isKeyed(type) ? name : defaultTitle(storableOf(name), storableOf(start.stableId), MAX_TITLE_LENGTH);
}

/** The investigation as it is answered: without its starting entity, and with a plain title where the generated one would name it, when the person does not get an answer for that entity. */
export function shown(mapping: MappingModel, references: StoredReferences, row: InvestigationRow, restricted?: RestrictedView, seen?: StillSeen): Investigation {
  const { startingEntityType: type, startingStableId: stored } = row;
  const start = type === null || stored === null ? null : { entityType: type, stableId: references.entityId(row.sourceId, type, stored) };
  const startHidden =
    start !== null && ((restricted !== undefined && !restricted.seesEntityType(start.entityType)) || (seen !== undefined && (seen === 'withheld' || !seen.entity(start.entityType, start.stableId))));
  return {
    id: row.id,
    sourceId: row.sourceId,
    title: row.titleSource === 'typed' ? references.title(row) : startHidden || seen === 'withheld' ? WITHHELD_TITLE : (remadeTitle(restricted, start) ?? references.title(row)),
    caseRef: row.caseRef,
    status: row.status,
    startingEntity: startHidden ? null : start,
    sourceState: sourceStateOf(mapping, row),
    createdAt: row.createdAt,
    lastEditedAt: row.lastEditedAt,
    version: row.version,
  };
}

function sourceOf(mapping: MappingModel, request: ReferenceOpenRequest): SourceModel {
  const source = mapping.sources.find((candidate) => candidate.id === request.sourceId);
  if (source === undefined) throw new AppError('NOT_FOUND');
  if (request.entity.sourceId !== request.sourceId) throw new AppError('SOURCE_MISMATCH');
  return source;
}

function entityTypeOf(source: SourceModel, request: ReferenceOpenRequest): EntityModel {
  const type = source.entities.find((candidate) => candidate.type === request.entity.entityType);
  if (type === undefined) throw new AppError('INVALID_REQUEST');
  return type;
}

/** What the answer says of an investigation: with the entity that was read when its source is as it was, and without one when it is not, since nothing is read from a source that changed. */
function answerOf(investigation: Investigation, created: boolean, entity: GraphNode | undefined, draft: OpenDraft, mark: AccessMark | undefined, basis?: string): OpenInvestigationResponse {
  const { sourceState } = investigation;
  if (sourceState === 'available') {
    if (entity === undefined) throw new Error('an available investigation is answered with its entity');
    return { investigation: { ...investigation, sourceState }, created, entity, draft, ...markFields(mark), ...(basis === undefined ? {} : { basis }) };
  }
  return { investigation: { ...investigation, sourceState }, created: false, draft, ...markFields(mark) };
}

type Planned = PlannedFrom & { readonly mask: boolean };

/** What a save may make the check of its draft cost: past it a draft may still be saved, but not made to cost more. */
const SAVE_CHECK_BUDGET_MS = 15_000;

/** The view an opening is planned from, and the check that the person still has it, which throws `CONFLICT` when they do not. */
interface HeldView {
  readonly plannedFrom: Planned;
  readonly mark: AccessMark | undefined;
  hold(): Promise<void>;
}

export function createInvestigationService(deps: InvestigationServiceDeps): InvestigationService {
  const readEntity = (call: OpenCall, plannedFrom: Planned) => deps.entities.read({ traceId: call.traceId, principal: call.principal, sourceId: call.request.sourceId, entityType: call.request.entity.entityType, stableId: call.request.entity.stableId, mask: call.request.mask === true, plannedFrom, ...(call.signal === undefined ? {} : { signal: call.signal }) });

  /** What follows the type's name in a generated title: the stable ID of a type that is not keyed, and for a keyed type the node's masked display title, so that neither the value nor its token is in a title. */
  async function titleSubjectOf(call: OpenCall, type: EntityModel, entity: GraphNode, plannedFrom: Planned): Promise<string> {
    if (!isKeyed(type)) return call.request.entity.stableId;
    return call.request.mask === true ? entity.display.title : (await deps.entities.read({ traceId: call.traceId, principal: call.principal, sourceId: call.request.sourceId, entityType: call.request.entity.entityType, stableId: call.request.entity.stableId, mask: true, plannedFrom: { restriction: plannedFrom.restriction, mask: true }, ...(call.signal === undefined ? {} : { signal: call.signal }) })).display.title;
  }

  async function draftOf(row: InvestigationRow, ownerId: string): Promise<OpenDraft> {
    const stored = await deps.store.readInvestigation(row.id, ownerId);
    if (stored === undefined) throw new Error('an investigation just written has no draft');
    const { version, notes, basedOnViewId } = stored.draft;
    return { version, notes, basedOnViewId };
  }

  async function create(call: OpenCall, source: SourceModel, type: EntityModel, countsPolicyVersion: string, held: HeldView): Promise<OpenAnswer> {
    const { request } = call;
    const entity = await readEntity(call, held.plannedFrom);
    const stored = deps.references.toStored(request.sourceId, request.entity.entityType, request.entity.stableId);
    const documents = initialDraftDocuments({ entityType: request.entity.entityType, stableId: stored });
    const subject = await titleSubjectOf(call, type, entity, held.plannedFrom);
    // asked after the last read of the source and before anything is kept or answered
    await held.hold();
    const { row, created } = await deps.store.createInvestigation({
      beforeWrite: call.beforeWrite,
      id: uuidv7(),
      sourceId: request.sourceId,
      sourceIdentityHash: identityHashOf(source),
      ownerId: call.principal.id,
      title: defaultTitle(storableOf(type.display.name ?? type.label), storableOf(subject), MAX_TITLE_LENGTH),
      caseRef: request.caseRef ?? null,
      startingEntityType: request.entity.entityType,
      startingStableId: stored,
      draft: { id: uuidv7(), layout: documents.layout, queryContext: documents.queryContext, mappingHash: source.configHash, contentHash: contentHashOf(documents), nodeCount: 1, edgeCount: 0, countsPolicyVersion, access: held.mark?.record },
    });
    let basis: string | undefined;
    // a reused row has a draft of its own, which its reader reads before saving
    if (held.mark !== undefined && created) {
      const answered = projected(row, documents, source.configHash, restrictedViewFor(deps.mapping, row.sourceId, held.plannedFrom.restriction)).documents;
      basis = deps.basis({ mark: held.mark, investigationId: row.id, stored: documents, answered });
    }
    // a row made meanwhile holds a title of its own, which is answered as any stored one is
    return { created, body: answerOf(shown(deps.mapping, deps.references, row, created ? undefined : restrictedViewFor(deps.mapping, row.sourceId, held.plannedFrom.restriction)), created, entity, await draftOf(row, call.principal.id), held.mark, basis) };
  }

  /** The event is inserted through the change's own transaction, so a sink that cannot take it rolls the change back and a rollback leaves no event. Only that refusal is `AUDIT_UNAVAILABLE`: it comes before the commit, so nothing was done. */
  const recordInTransaction = (event: Parameters<AuditSink['record']>[0], transaction: AuditTransaction): Promise<void> =>
    deps.audit.record(event, { transaction }).catch(() => {
      throw new AppError('AUDIT_UNAVAILABLE');
    });

  /** Those of the asked investigations that the person is still listed, each as a list shows it. */
  async function namedRows(principal: Principal, ids: readonly string[], anyStatus: boolean) {
    const access = await deps.access.list({ principal, sourceIds: await deps.store.readLibrary((reader) => reader.listInvestigationSourceIds(principal.id)) });
    const rows = await deps.store.readLibrary((reader) => reader.readNamedInvestigations({ ownerId: principal.id, ids, sourceIds: access.sourceIds, ...(anyStatus ? { anyStatus } : {}) }));
    const withheld = withheldOf(deps.mapping, principal, access);
    return rows.map((row) => ({ ...shown(deps.mapping, deps.references, row, undefined, withheld.withholds(row) ? 'withheld' : undefined), sourceAlias: row.sourceAlias }));
  }

  async function listDeletedOf(call: { readonly withheld: ReturnType<typeof withheldOf>; readonly restrictedOf: (row: InvestigationRow) => RestrictedView | undefined; readonly principal: Principal; readonly limit: number; readonly position: ListPosition | undefined; readonly binding: CursorBinding; readonly shownRetention: Pick<InvestigationListResponse, 'retention'>; readonly sourceId: string | undefined; readonly text: string | undefined; readonly sourceIds: readonly string[]; readonly liveSourceIds: readonly string[]; readonly everySourceIds: readonly string[] | undefined }): Promise<InvestigationListResponse> {
    const { principal, limit, binding, sourceIds, liveSourceIds } = call;
    return deps.store.readLibrary(async (reader) => {
      const filters = { ownerId: principal.id, sourceIds, sourceId: call.sourceId, text: call.text, withheld: call.withheld.rows };
      const found = await reader.listDeletedInvestigations({ ...filters, limit: limit + 1, after: call.position });
      const matching = await reader.countDeletedMatching(filters);
      const counts = await reader.countInvestigations({ ownerId: principal.id, sourceIds: liveSourceIds });
      const views = await reader.countNamedViews({ ownerId: principal.id, sourceIds: liveSourceIds });
      const all = await everyCountOf(reader, principal.id, call.everySourceIds);
      const page = found.slice(0, limit);
      const last = page.at(-1);
      const items = [];
      // one row at a time, so that no more than one draft and one view are held beside the page
      for (const row of page) {
        const without = call.withheld.withholds(row);
        items.push({ ...shown(deps.mapping, deps.references, row, undefined, without ? 'withheld' : undefined), startingEntity: without || row.startingEntityType === null ? null : { entityType: row.startingEntityType }, sourceAlias: row.sourceAlias, save: await answeredSave(row.save, alikeFor(call.restrictedOf(row)), () => reader.readSaveBasis(row.id, principal.id)), nodeCount: null, edgeCount: null, ...(row.deletedAt === undefined ? {} : { deletedAt: row.deletedAt }), ...(row.purgeAfter === undefined ? {} : { purgeAfter: row.purgeAfter }) });
      }
      return {
        ...call.shownRetention,
        items,
        nextCursor: found.length > limit && last !== undefined ? deps.cursors.mint(binding, { editedKey: last.lastEditedKey, id: last.id }) : null,
        matching: { value: matching, quality: 'exact' as const, scope: 'investigations-matching' as const },
        counts: {
          investigations: { value: counts.investigations, quality: 'exact' as const, scope: 'investigations' as const },
          sources: { value: counts.sources, quality: 'exact' as const, scope: 'investigation-sources' as const },
          ...all,
          savedViews: { count: { value: views.views, quality: 'exact' as const, scope: 'named-views' as const }, lastEditedAt: views.lastEditedAt },
        },
      };
    });
  }

  /** The `all` count of a signed-in person's answer; nothing where no one signs in. */
  async function everyCountOf(reader: LibraryReader, ownerId: string, sourceIds: readonly string[] | undefined) {
    return sourceIds === undefined ? {} : { all: { value: await reader.countEveryInvestigation({ ownerId, sourceIds }), quality: 'exact' as const, scope: 'all-investigations' as const } };
  }

  /** What of the starting entity the person still gets, asked before anything is written; `undefined` where nothing needs asking. */
  async function startSeen(row: InvestigationRow, principal: Principal, asked: Restricted): Promise<StillSeen | undefined> {
    const { sourceId, startingEntityType: type, startingStableId: stored } = row;
    if (sourceStateOf(deps.mapping, row) !== 'available') return 'withheld';
    if (type === null || stored === null || restrictedViewFor(deps.mapping, sourceId, asked.restriction)?.seesEntityType(type) === false) return undefined;
    const [seen] = await deps.visible({ ...asked, principal, sourceId, sets: [{ start: { entityType: type, stableId: deps.references.entityId(sourceId, type, stored) } }] });
    return seen;
  }

  const documentsOf = (draft: { readonly layout: unknown; readonly queryContext: unknown }): Documents => ({ layout: layoutDocumentSchema.parse(draft.layout), queryContext: queryContextDocumentSchema.parse(draft.queryContext) });

  /**
   * A stored draft as it is answered before the source is asked: without what is hidden from the person, in the references the API returns now, and checked against the mapping. `stored` is the same
   * without what is hidden, in the references it is stored with.
   */
  function projected(row: InvestigationRow, whole: Documents, mappingHash: string, restricted: RestrictedView | undefined) {
    const { sourceId } = row;
    // what the person does not see is taken out before anything of the documents is read, converted or checked against the mapping
    const stored = { layout: restricted?.layout(whole.layout) ?? whole.layout, queryContext: restricted?.queryContext(whole.queryContext) ?? whole.queryContext };
    const layout = deps.references.layout(sourceId, stored.layout);
    let queryContext = deps.references.queryContext(sourceId, stored.queryContext);
    const source = sourceStateOf(deps.mapping, row) === 'available' ? (restricted?.source ?? deps.mapping.sources.find((candidate) => candidate.id === sourceId)) : undefined;
    // the check compares the mapping only: nothing is read from the source, and a source that was removed or re-pointed is not judged here
    let mappingChange: MappingChange | undefined;
    if (source !== undefined) {
      const reviewed = reviewedFilters(source, mappingHash !== source.configHash, stored.queryContext.filters, queryContext);
      queryContext = reviewed.queryContext;
      mappingChange = reviewed.mappingChange;
    }
    return { stored, documents: { layout, queryContext }, source, mappingChange };
  }

  /**
   * Gathers everything an answer with a stored investigation's documents needs, every read of the source included, so that a caller that writes can do so after it. What it gives back builds the answer from
   * that, for the row as it is then.
   */
  async function prepared(stored: StoredInvestigation, principal: Principal, mark: AccessMark | undefined, asked?: Restricted, signal?: AbortSignal): Promise<(row: InvestigationRow) => InvestigationResponse> {
    const { sourceId, id } = stored.investigation;
    const restricted = asked === undefined ? undefined : restrictedViewFor(deps.mapping, sourceId, asked.restriction);
    const whole = documentsOf(stored.draft);
    const { documents, source, mappingChange } = projected(stored.investigation, whole, stored.draft.mappingHash, restricted);
    let seen: StillSeen | undefined;
    let answered = documents;
    const available = sourceStateOf(deps.mapping, stored.investigation) === 'available';
    // nothing stored of a source that is gone can be checked against it, so a signed-in person is answered none of it
    if (asked !== undefined || (!available && principal.grantsVersion !== undefined)) {
      const [first = 'withheld'] = available && asked !== undefined ? await deps.visible({ ...asked, principal, sourceId, sets: [{ start: startOf(deps.references, stored.investigation, restricted), ...documents }], ...(signal === undefined ? {} : { signal }) }) : [];
      seen = first;
      answered = onlySeen(documents, first);
    }
    const unmapped = source === undefined ? undefined : unmappedItemsOf(source, answered.layout, answered.queryContext);
    const change = seen === 'withheld' ? undefined : mappingChange;
    const basis = mark === undefined ? undefined : deps.basis({ mark, investigationId: id, stored: kept(sourceId, whole), answered });
    const accessChanged = available && narrowedSince(stored.draft.access, mark?.record);
    const save: InvestigationSave = stored.savedAt === null ? { state: 'unsaved', savedAt: null } : { state: 'saved', savedAt: stored.savedAt };
    return (row) =>
      investigationResponseSchema.parse({
        investigation: shown(deps.mapping, deps.references, row, restricted, seen),
        draft: { version: stored.draft.version, ...answered, notes: stored.draft.notes, basedOnViewId: stored.draft.basedOnViewId },
        save,
        ...(unmapped === undefined ? {} : { unmapped }),
        ...(change === undefined ? {} : { mappingChange: change }),
        ...(basis === undefined ? {} : { basis }),
        ...(accessChanged ? { accessChanged } : {}),
      });
  }

  const shownAs = (restriction: Restriction | undefined): AlikeFor => (sourceId) => alikeFor(restrictedViewFor(deps.mapping, sourceId, restriction));

  async function readStored(id: string, principal: Principal, mark: AccessMark | undefined, asked?: Restricted, signal?: AbortSignal): Promise<InvestigationResponse> {
    const stored = await deps.store.readInvestigation(id, principal.id, shownAs(asked?.restriction));
    if (stored === undefined) throw new AppError('NOT_FOUND');
    return (await prepared(stored, principal, mark, asked, signal))(stored.investigation);
  }

  const kept = (sourceId: string, documents: Documents): Documents => asKept(documents, (filters) => deps.references.keptFilters(sourceId, filters));

  /** `seen`, which judges references as the API returns them, asked with references as they are stored. */
  function storedSeen(sourceId: string, seen: Exclude<StillSeen, 'withheld'>): StillSeen {
    const ref = (node: { readonly t: string; readonly id: string }) => ({ t: node.t, id: deps.references.entityId(sourceId, node.t, node.id) });
    return {
      entity: (type, id) => seen.entity(type, deps.references.entityId(sourceId, type, id)),
      edge: (edge) => seen.edge({ ...edge, from: ref(edge.from), to: ref(edge.to), ...(edge.id === undefined ? {} : { id: decodeStored(edge.id) }) }),
    };
  }

  /** The time the check of these documents of an investigation is reckoned to take. */
  function checkCost(row: InvestigationRow, restricted: RestrictedView | undefined, documents: Documents, page: number): number {
    return checkCostOf(row.sourceId, { start: startOf(deps.references, row, restricted), ...documents }, page);
  }

  /**
   * The stored and the sent documents read again for a person something is hidden from. A check that did not finish stores nothing: the draft is refused as too much where the check's own deadline passed, and
   * otherwise as the source's failure, so that the edits are kept and sent again.
   */
  async function checkedForSave(asked: Restricted, principal: Principal, row: InvestigationRow, restricted: RestrictedView | undefined, sets: readonly Documents[]): Promise<Exclude<StillSeen, 'withheld'>> {
    const start = startOf(deps.references, row, restricted);
    let unchecked: AppError | undefined;
    const [seen] = await deps.visible({ ...asked, principal, sourceId: row.sourceId, sets: sets.map((documents) => ({ start, ...documents })), onUnchecked: (failure) => (unchecked = failure) });
    if (unchecked !== undefined) throw ranOutOfTime(unchecked) ? new AppError('INVALID_REQUEST', { reason: 'draft-over-read-limit' }) : unchecked;
    if (seen === undefined || seen === 'withheld') throw new Error('a check that finished answers what was seen');
    return seen;
  }

  /**
   * What a signed-in person's save stores, and the basis that follows it; `CONFLICT` where the draft they saved from would now be read as something else. For a person something is hidden from, what they
   * were not shown is kept beside what they sent. Every read of the source is made here, before the write, as one request.
   */
  async function heldSave(save: { readonly stored: StoredInvestigation; readonly sent: Documents; readonly mappingHash: string; readonly principal: Principal; readonly mark: AccessMark; readonly asked: Restricted | undefined; readonly basis: string }) {
    const { stored, sent, mappingHash, principal, mark, asked } = save;
    const row = stored.investigation;
    const restricted = asked === undefined ? undefined : restrictedViewFor(deps.mapping, row.sourceId, asked.restriction);
    const whole = documentsOf(stored.draft);
    const before = projected(row, whole, stored.draft.mappingHash, restricted);
    const seen = asked === undefined ? undefined : await checkedForSave(asked, principal, row, restricted, [before.documents, projected(row, sent, mappingHash, restricted).documents]);
    const basisOf = (stored: Documents, answered: Documents): string => deps.basis({ mark, investigationId: row.id, stored: kept(row.sourceId, stored), answered });
    if (basisOf(whole, seen === undefined ? before.documents : onlySeen(before.documents, seen)) !== save.basis) {
      // made from a read that showed nothing, of a draft that now shows something: the page holds its edits, where the access conflict would have it read again without a word
      if (seen !== undefined && basisOf(whole, onlySeen(before.documents, 'withheld')) === save.basis) throw new AppError('CONFLICTED_VIEW_VERSION', { reason: 'read-showed-nothing' });
      throw new AppError('CONFLICT', { reason: 'read-access-changed' });
    }
    if (seen === undefined) return { documents: sent, basis: basisOf(sent, projected(row, sent, mappingHash, restricted).documents) };
    const found = storedSeen(row.sourceId, seen);
    const shownBefore = onlySeen(before.stored, found);
    // judged on what they sent and what they were shown: what is kept beside their work never changes the answer. Removing and moving are never refused, only a draft made to cost more than it did
    const page = (await deps.access.pageInForce?.(row.sourceId, asked?.traceId ?? '')) ?? deps.mapping.sources.find((candidate) => candidate.id === row.sourceId)?.budgets.maxPage ?? 1;
    const cost = checkCost(row, restricted, projected(row, sent, mappingHash, restricted).documents, page);
    if (cost > SAVE_CHECK_BUDGET_MS && cost > checkCost(row, restricted, onlySeen(before.documents, seen), page)) throw new AppError('INVALID_REQUEST', { reason: 'draft-over-read-limit' });
    // only what they would be shown of what they send is stored, so nothing they send adds to what is kept beside their work
    const given = onlySeen(sent, found);
    // a save of what they were shown stores what is stored, so it answers as it would with nothing kept beside their work
    const asShown = canonicalText(given) === canonicalText(kept(row.sourceId, shownBefore));
    const { basedOnViewId } = stored.draft;
    const view = asShown || basedOnViewId === null ? undefined : await deps.store.readNamedViewDocuments(row.id, basedOnViewId, principal.id);
    const based = view === undefined ? undefined : documentsOf(view);
    const documents = asShown
      ? kept(row.sourceId, whole)
      : keepLeftOut(whole, shownBefore, given, (filters) => deps.references.keptFilters(row.sourceId, filters), based && { stored: based, shown: restricted?.layout(based.layout) ?? based.layout });
    return { documents, basis: basisOf(documents, onlySeen(projected(row, documents, mappingHash, restricted).documents, seen)) };
  }

  /** The source of the caller's investigation, a deleted one too, once the person's grant on it is asked for; `NOT_FOUND` for one that is not theirs, before the grant is asked. */
  async function requireOwnGrant(id: string, principal: Principal, traceId: string): Promise<GrantHeld & { readonly sourceId: string }> {
    const sourceId = await deps.store.readInvestigationSourceId(id, principal.id);
    if (sourceId === undefined) throw new AppError('NOT_FOUND');
    return { ...(await deps.access.requireGrant({ traceId, principal, sourceId })), sourceId };
  }

  return {
    async open(call) {
      const { request } = call;
      const asked = { traceId: call.traceId, principal: call.principal, sourceId: request.sourceId };
      const { policyVersion: allowedUnder, view, masksValues, mark } = await deps.access.requireView(asked);
      // every read of the source is of this view and masking, and the decision is asked once more before the answer
      const plannedFrom = { restriction: view.restriction, mask: masksValues(request.mask === true) };
      const held: HeldView = {
        plannedFrom,
        mark,
        hold: async () => {
          const now = await deps.access.requireView(asked);
          if (viewChanged(plannedFrom, { restriction: now.view.restriction, mask: now.masksValues(request.mask === true) })) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
        },
      };
      const source = sourceOf(deps.mapping, request);
      // for a person something is hidden from, a type they do not see is not found, hidden or undeclared alike, and nothing is looked up or read from a token for it
      const unseen = view.allowlist.hidden !== undefined && !view.allowlist.entityLabels.has(request.entity.entityType);
      // a reference of a keyed type is a token of this deployment for this source and type before anything is looked up with it, whether or not an earlier investigation is found
      if (!unseen) deps.references.authenticate(request.sourceId, request.entity.entityType, request.entity.stableId);
      // the reuse query runs before the type is checked against the mapping, so a type the mapping does not name must at least be text PostgreSQL holds
      if (!isStorableText(request.entity.entityType)) throw new AppError('INVALID_REQUEST');
      deps.access.admit({ traceId: call.traceId, principal: call.principal, sourceId: request.sourceId });
      if (unseen) await deps.access.refuseHidden({ traceId: call.traceId, principal: call.principal, sourceId: request.sourceId });
      const reusable = async (stored: string) => (request.caseRef === undefined ? undefined : deps.store.findReusableInvestigation({ ownerId: call.principal.id, sourceId: request.sourceId, caseRef: request.caseRef, entityType: request.entity.entityType, stableId: stored }));
      // the entity is found under the form it is stored in now, and under the form it had before the mapping changed whether the type is keyed
      let existing: InvestigationRow | undefined;
      for (const stored of deps.references.storedForms(request.sourceId, request.entity.entityType, request.entity.stableId)) {
        existing = await reusable(stored);
        if (existing !== undefined) break;
      }
      if (existing === undefined) return create(call, source, entityTypeOf(source, request), allowedUnder, held);
      const investigation = shown(deps.mapping, deps.references, existing, restrictedViewFor(deps.mapping, existing.sourceId, view.restriction));
      // an investigation whose source now points at another database is returned as it is: nothing is read from the new database under the old investigation, and the mapping that replaced the old one need not hold the type
      if (investigation.sourceState !== 'available') {
        // nothing stored can be read again here, so a signed-in person, and one something is hidden from, is answered without its starting entity and generated title
        const answered = view.restriction === undefined && call.principal.grantsVersion === undefined ? investigation : shown(deps.mapping, deps.references, existing, undefined, 'withheld');
        return { created: false, body: answerOf(answered, false, undefined, await draftOf(existing, call.principal.id), mark) };
      }
      entityTypeOf(source, request);
      const entity = await readEntity(call, plannedFrom);
      const type = entityTypeOf(source, request);
      // a generated title that held the value is shown as the masked display title once the node is loaded
      const title = existing.titleSource !== 'typed' && isKeyed(type) && investigation.title === (type.display.name ?? type.label) ? defaultTitle(type.display.name ?? type.label, await titleSubjectOf(call, type, entity, plannedFrom), MAX_TITLE_LENGTH) : investigation.title;
      const draft = await draftOf(existing, call.principal.id);
      await held.hold();
      return { created: false, body: answerOf({ ...investigation, title }, false, entity, draft, mark) };
    },
    async list({ principal, limit = DEFAULT_INVESTIGATION_LIST_LIMIT, cursor, status, deleted = false, sourceId, text }) {
      if (status !== undefined && deleted) throw new AppError('INVALID_REQUEST');
      if (limit < 1) throw new AppError('INVALID_REQUEST');
      if (limit > MAX_INVESTIGATION_LIST_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: MAX_INVESTIGATION_LIST_LIMIT });
      // left out while the saved number cannot be read: a list never says a number that no deletion would use
      const days = await deps.retention.shown();
      const shownRetention = days === undefined ? {} : { retention: { deletedInvestigationsDays: days } };
      // the policy may read the store, so no connection is held while it answers: the sources are read and decided first, and the snapshot then reads the rows, `matching` and the counts of those sources together
      const liveIds = await deps.store.readLibrary((reader) => reader.listInvestigationSourceIds(principal.id));
      const signedIn = principal.grantsVersion !== undefined;
      // a signed-in person's answer counts their deleted investigations too, so the sources of those are decided as well
      const deletedIds = deleted || signedIn ? await deps.store.readLibrary((reader) => reader.listDeletedInvestigationSourceIds(principal.id)) : [];
      const access = await deps.access.list({ principal, sourceIds: [...new Set([...liveIds, ...deletedIds])] });
      const readable = (ids: readonly string[]): string[] => access.sourceIds.filter((id) => ids.includes(id));
      const binding: CursorBinding = { source: null, principal: principal.id, policyVersion: access.version, filterHash: createHash('sha256').update(JSON.stringify([deleted ? 'deleted' : (status ?? 'open'), sourceId ?? null, text ?? null])).digest('hex'), sort: deleted ? DELETED_LIST_SORT : LIST_SORT, target: LIST_TARGET, targetVersion: '1' };
      const position = cursor === undefined ? undefined : listPositionSchema.safeParse(deps.cursors.verify(cursor, binding));
      if (position !== undefined && !position.success) throw new AppError('CURSOR_INVALIDATED');
      const withheld = withheldOf(deps.mapping, principal, access);
      const restrictedOf = (row: InvestigationRow) => restrictedViewFor(deps.mapping, row.sourceId, access.restrictionOn(row.sourceId));
      const everySourceIds = signedIn ? readable([...liveIds, ...deletedIds]) : undefined;
      if (deleted) return listDeletedOf({ withheld, restrictedOf, principal, limit, position: position?.data, binding, shownRetention, sourceId, text, sourceIds: readable(deletedIds), liveSourceIds: readable(liveIds), everySourceIds });
      const sourceIds = readable(liveIds);
      return deps.store.readLibrary(async (reader) => {
        const filters = { ownerId: principal.id, sourceIds, status: status ?? 'open', sourceId, text, withheld: withheld.rows };
        const found = await reader.listInvestigations({ ...filters, limit: limit + 1, after: position?.data });
        const matching = await reader.countMatching(filters);
        const counts = await reader.countInvestigations({ ownerId: principal.id, sourceIds });
        const views = await reader.countNamedViews({ ownerId: principal.id, sourceIds });
        const all = await everyCountOf(reader, principal.id, everySourceIds);
        const page = found.slice(0, limit);
        const last = page.at(-1);
        const items = [];
        // one row at a time, so that no more than one draft and one view are held beside the page
        for (const row of page) {
          const without = withheld.withholds(row);
          // counted on this source as it is now, under the access the person has now
          const countsShown = !without && sourceStateOf(deps.mapping, row) === 'available' && row.countsPolicyVersion === access.versionOf(row.sourceId);
          items.push({ ...shown(deps.mapping, deps.references, row, undefined, without ? 'withheld' : undefined), sourceAlias: row.sourceAlias, save: await answeredSave(row.save, alikeFor(restrictedOf(row)), () => reader.readSaveBasis(row.id, principal.id)), nodeCount: countsShown ? row.nodeCount : null, edgeCount: countsShown ? row.edgeCount : null, ...(signedIn ? { owner: { name: row.ownerName } } : {}) });
        }
        return {
          ...shownRetention,
          items,
          nextCursor: found.length > limit && last !== undefined ? deps.cursors.mint(binding, { editedKey: last.lastEditedKey, id: last.id }) : null,
          matching: { value: matching, quality: 'exact' as const, scope: 'investigations-matching' as const },
          counts: {
            investigations: { value: counts.investigations, quality: 'exact' as const, scope: 'investigations' as const },
            sources: { value: counts.sources, quality: 'exact' as const, scope: 'investigation-sources' as const },
            ...all,
            savedViews: { count: { value: views.views, quality: 'exact' as const, scope: 'named-views' as const }, lastEditedAt: views.lastEditedAt },
          },
        };
      });
    },
    async named({ principal, ids }) {
      if (ids.length > CHAT_INVESTIGATION_IDS_MAX) throw new Error('a call names more investigations than a chunk holds');
      const asked = [...new Set(ids.filter((id) => UUID.test(id)))];
      if (asked.length === 0) return [];
      const rows = await namedRows(principal, asked, false);
      return rows.map(({ id, title, caseRef, sourceId, sourceAlias, sourceState }) => ({ id, title, caseRef, sourceId, sourceAlias, sourceState }));
    },
    async labelled({ principal, ids }) {
      const asked = [...new Set(ids.filter((id) => UUID.test(id)))];
      if (asked.length === 0) return [];
      const rows = await namedRows(principal, asked, true);
      return rows.filter((each) => each.sourceState === 'available').map(({ id, title, caseRef, sourceId }) => ({ id, title, caseRef, sourceId }));
    },
    async saveDraft({ traceId, id, principal, expectedVersion, draft, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      const { mark } = held;
      // a signed-in person says which read of the draft the save was made from
      if (mark !== undefined && draft.basis === undefined) throw new AppError('INVALID_REQUEST');
      const stored = await deps.store.readInvestigation(id, principal.id);
      if (stored === undefined) throw new AppError('NOT_FOUND');
      const readOnly = readOnlyStatusOf(stored.investigation.status);
      if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
      const { sourceId } = stored.investigation;
      const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
      if (source === undefined) throw sourceChangedError('removed');
      const state = sourceStateOf(deps.mapping, stored.investigation);
      if (state !== 'available') throw sourceChangedError(state);
      // what a person with a restriction sends of a type they do not see is taken out before the mapping is asked anything of it, so that it is answered as a type the source does not declare
      const restricted = restrictedViewFor(deps.mapping, sourceId, held.restriction);
      const given = restricted === undefined ? draft : { layout: restricted.layout(draft.layout), queryContext: restricted.queryContext(draft.queryContext) };
      let documents: Documents = { layout: deps.references.storedLayout(sourceId, given.layout), queryContext: deps.references.storedQueryContext(sourceId, given.queryContext) };
      // judged on what was sent alone: what is kept beside it for a person something is hidden from has room of its own, and never changes the answer
      // what was kept can leave a stored document past the limit, and a person nothing is hidden from is shown all of it, so they can save it back
      const before = documentsOf(stored.draft);
      const bytesOf = (document: unknown) => Buffer.byteLength(JSON.stringify(document));
      const overLimit = (part: keyof Documents): boolean => {
        const limit = (restricted === undefined && bytesOf(before[part]) > MAX_DRAFT_DOCUMENT_BYTES ? 2 : 1) * MAX_DRAFT_DOCUMENT_BYTES;
        return (restricted === undefined ? [documents[part]] : [draft[part], documents[part]]).some((document) => bytesOf(document) > limit);
      };
      if (overLimit('layout') || overLimit('queryContext')) throw new AppError('INVALID_REQUEST');
      let basis: string | undefined;
      if (mark !== undefined && draft.basis !== undefined) {
        // the version is judged first, so that a stale save reads nothing
        if (stored.draft.version !== expectedVersion) throw new AppError('CONFLICTED_VIEW_VERSION');
        ({ documents, basis } = await heldSave({ stored, sent: documents, mappingHash: source.configHash, principal, mark, asked: restrictedBy(held, traceId), basis: draft.basis }));
      } else if (restricted !== undefined) {
        // a save of what they are shown stores what is stored, so it answers as it would with nothing hidden
        const whole = kept(sourceId, documentsOf(stored.draft));
        if (canonicalText(documents) === canonicalText({ layout: restricted.layout(whole.layout), queryContext: restricted.queryContext(whole.queryContext) })) documents = whole;
      }
      const result = await deps.store.saveDraft({
        beforeWrite,
        investigationId: id,
        ownerId: principal.id,
        expectedVersion,
        ...documents,
        notes: draft.notes,
        mappingHash: source.configHash,
        nodeCount: documents.queryContext.loaded.nodes.length,
        edgeCount: documents.queryContext.loaded.edges.length,
        countsPolicyVersion: held.policyVersion,
        access: mark?.record,
        contentHashOf: ({ aiNotes }) => contentHashOf(documents, draft.notes, aiNotes),
        shownAlike: alikeFor(restricted),
      });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'conflict') throw new AppError('CONFLICTED_VIEW_VERSION');
      return { version: result.version, save: result.save, notes: draft.notes, ...(basis === undefined ? {} : { basis }) };
    },
    async appendAiNotes({ traceId, id, principal, expectedVersion, entry, maxRefs, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      if (entry.sentences.length > AI_NOTES_MAX_SENTENCES || entry.inputRefs.length > maxRefs) throw new AppError('INVALID_REQUEST', { reason: 'ai-notes-entry-too-large' });
      const stored = await deps.store.readInvestigation(id, principal.id);
      if (stored === undefined) throw new AppError('NOT_FOUND');
      const readOnly = readOnlyStatusOf(stored.investigation.status);
      if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
      const state = sourceStateOf(deps.mapping, stored.investigation);
      if (state !== 'available') throw sourceChangedError(state);
      const result = await deps.store.appendAiNotes({
        investigationId: id,
        ownerId: principal.id,
        expectedVersion,
        entry,
        beforeWrite,
        maxEntries: AI_NOTES_MAX_ENTRIES,
        contentHashOf: ({ layout, queryContext, notes, aiNotes }) => contentHashOf({ layout, queryContext }, notes, aiNotes),
        shownAlike: alikeFor(restrictedViewFor(deps.mapping, stored.investigation.sourceId, held.restriction)),
      });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'conflict') throw new AppError('CONFLICTED_VIEW_VERSION');
      if (result.outcome === 'full') throw new AppError('INVALID_REQUEST', { reason: 'ai-notes-full' });
      return { outcome: result.outcome, version: result.version, save: result.save };
    },
    async checkAiNotesWrite({ traceId, id, principal }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      await requireOwnGrant(id, principal, traceId);
      const stored = await deps.store.readInvestigation(id, principal.id);
      if (stored === undefined) throw new AppError('NOT_FOUND');
      const readOnly = readOnlyStatusOf(stored.investigation.status);
      if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
      const state = sourceStateOf(deps.mapping, stored.investigation);
      if (state !== 'available') throw sourceChangedError(state);
    },
    async readAiNotes({ traceId, id, principal }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      const result = await deps.store.readAiNotes(id, principal.id, alikeFor(restrictedViewFor(deps.mapping, held.sourceId, held.restriction)));
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      return { entries: result.entries, version: result.version, save: result.save };
    },
    async rename({ traceId, id, principal, expectedVersion, title, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      const stored = await deps.store.readInvestigation(id, principal.id);
      if (stored === undefined) throw new AppError('NOT_FOUND');
      const frozen = readOnlyStatusOf(stored.investigation.status);
      if (frozen !== undefined) throw readOnlyRefusal(frozen);
      const changed = sourceChangedRefusal(sourceStateOf(deps.mapping, stored.investigation));
      if (changed !== undefined) throw changed;
      const asked = restrictedBy(held, traceId);
      // every read the answer needs is made before the write, so a refusal there changes nothing
      const seen = asked === undefined ? undefined : await startSeen(stored.investigation, principal, asked);
      const result = await deps.store.renameInvestigation({ investigationId: id, ownerId: principal.id, expectedVersion, title, beforeWrite });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'conflict') throw new AppError('CONFLICT');
      return { investigation: shown(deps.mapping, deps.references, result.row, restrictedViewFor(deps.mapping, result.row.sourceId, held.restriction), seen) };
    },
    async changeStatus({ traceId, id, principal, expectedVersion, status, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      const asked = restrictedBy(held, traceId);
      let seen: StillSeen | undefined;
      if (asked !== undefined) {
        const before = await deps.store.readInvestigation(id, principal.id);
        if (before === undefined) throw new AppError('NOT_FOUND');
        seen = await startSeen(before.investigation, principal, asked);
      }
      const event = { actorId: principal.id, actorRole: principal.role, action: auditActionOf(status), traceId };
      let result;
      // a change the person's look refused is not a write that failed
      let refused = false;
      try {
        result = await deps.store.changeInvestigationStatus({
          investigationId: id,
          ownerId: principal.id,
          expectedVersion,
          status,
          beforeClose: (transaction) => deps.chats.apply(id, transaction),
          // the person is looked at with the row locked, and before the event, so a refusal writes neither
          beforeCommit: async (row, transaction) => {
            await beforeWrite?.().catch((error: unknown) => {
              refused = true;
              throw error;
            });
            await recordInTransaction({ ...event, result: 'success', sourceId: row.sourceId }, transaction);
          },
        });
      } catch (error) {
        // the write failed, so the event says so; a sink that cannot take it must not hide the failure of the write
        if (!refused) await deps.audit.record({ ...event, result: 'failed' }).catch(() => undefined);
        throw error;
      }
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'conflict') throw new AppError('CONFLICT');
      if (result.outcome === 'not-allowed') throw new AppError('CONFLICT', { reason: 'status-change-not-allowed' });
      // nothing stored of a source that is gone can be read again, so a signed-in person is answered none of it, as for a read
      const gone = principal.grantsVersion !== undefined && sourceStateOf(deps.mapping, result.row) !== 'available';
      return { investigation: { ...shown(deps.mapping, deps.references, result.row, restrictedViewFor(deps.mapping, result.row.sourceId, held.restriction), gone ? 'withheld' : seen), closedAt: result.row.closedAt, archivedAt: result.row.archivedAt } };
    },
    async read({ traceId, id, principal, signal }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      return { ...(await readStored(id, principal, held.mark, restrictedBy(held, traceId), signal)), ...markFields(held.mark) };
    },
    async answerFor({ traceId, principal, stored, held, signal }) {
      return { ...(await prepared(stored, principal, held.mark, restrictedBy(held, traceId), signal))(stored.investigation), ...markFields(held.mark) };
    },
    async stored({ id, principal }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      return readStored(id, principal, undefined);
    },
    async delete({ traceId, id, principal, expectedVersion, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      await requireOwnGrant(id, principal, traceId);
      const result = await deps.store.deleteInvestigation({
        investigationId: id,
        ownerId: principal.id,
        expectedVersion,
        retentionDays: deps.retention.days,
        beforeCommit: async (row, transaction) => {
          await beforeWrite?.();
          await recordInTransaction({ actorId: principal.id, actorRole: principal.role, action: 'investigation.delete', traceId, result: 'success', sourceId: row.sourceId }, transaction);
        },
      });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'conflict') throw new AppError('CONFLICT');
      return { id: result.row.id, version: result.row.version, deletedAt: result.deletedAt, purgeAfter: result.purgeAfter };
    },
    async restore({ traceId, id, principal, expectedVersion, signal, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const held = await requireOwnGrant(id, principal, traceId);
      const asked = restrictedBy(held, traceId);
      // for a person something is hidden from, the answer's reads are made before the restore, so a refusal there restores nothing
      let answer: ((row: InvestigationRow) => InvestigationResponse) | undefined;
      if (asked !== undefined) {
        const deleted = await deps.store.readDeletedInvestigation(id, principal.id, shownAs(asked.restriction));
        if (deleted === undefined) throw new AppError('NOT_FOUND');
        answer = await prepared(deleted, principal, held.mark, asked, signal);
      }
      const result = await deps.store.restoreInvestigation({
        investigationId: id,
        ownerId: principal.id,
        expectedVersion,
        beforeCommit: async (row, transaction) => {
          await beforeWrite?.();
          await recordInTransaction({ actorId: principal.id, actorRole: principal.role, action: 'investigation.restore', traceId, result: 'success', sourceId: row.sourceId }, transaction);
        },
      });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'conflict') throw new AppError('CONFLICT');
      return { ...(answer === undefined ? await readStored(id, principal, held.mark) : answer(result.row)), ...markFields(held.mark) };
    },
  };
}
