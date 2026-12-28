import { DEFAULT_VIEW_PAGE, MAX_VIEW_PAGE, layoutDocumentSchema, queryContextDocumentSchema, type AuditSink, type RestoreViewResponse, type NamedView, type SaveViewRequest, type SaveViewResponse, type ViewListResponse, type DeleteViewResponse } from '@neburyx/contracts';
import { z } from 'zod';
import type { InvestigationStore, StoredInvestigation } from '../db/investigations-repository.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { StoredView, ViewDocuments, ViewStore } from '../db/views-repository.js';
import { AppError } from '../errors.js';
import { markFields } from '../identity/access-tag.js';
import { narrowedSince } from '../identity/saved-access.js';
import { uuidv7 } from '../identity/uuid.js';
import type { Principal } from '../seams/seams.js';
import type { MappingModel } from '../mapping/model.js';
import { contentHashOf } from './draft.js';
import { alikeFor } from './shown-save.js';
import { type ChangeCall, sourceStateOf } from './investigation-service.js';
import { reviewedFilters } from './mapping-change.js';
import { readOnlyRefusal, readOnlyStatusOf, sourceChangedRefusal } from './read-only.js';
import { recordViewRestore, viewEvent, type ViewCall } from './view-audit.js';
import { restrictedViewFor } from './restricted-view.js';
import { onlySeen, startOf, type SeenCall, type StillSeen } from './visible-items.js';
import { asKept, type DraftBasis } from './draft-basis.js';
import { savedAsGenerated, viewNameFor } from './view-name.js';
import { withheldOf } from './withheld-rows.js';
import type { StoredReferences } from './stored-references.js';
import type { GrantHeld, SourceAccess } from './source-access.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_TARGET = 'GET /v1/investigations/:id/views';
const LIST_SORT = 'created-desc';

const SAVE_AUDIT_ACTION = 'investigation.view.save';
const RENAME_AUDIT_ACTION = 'investigation.view.rename';
const DELETE_AUDIT_ACTION = 'investigation.view.delete';

const positionSchema = z.strictObject({ createdKey: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), id: z.string().regex(UUID) });

/** Every member asks, after the investigation is found to be the caller's and before anything else, whether they still hold the grant on its source: without it, `NOT_FOUND`. */
export interface ViewService {
  /** Copies the caller's draft into a new named view, with the note given, when `expectedDraftVersion` is the draft's version. `CONFLICTED_VIEW_VERSION` when it is not, `CONFLICT` when the title was read at another version of the investigation. */
  save(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly expectedDraftVersion: number; readonly request: SaveViewRequest }): Promise<SaveViewResponse>;
  /** A page of the investigation's named views, newest first. A `limit` of 0 is `INVALID_REQUEST`; above the maximum it is `QUERY_BUDGET_EXCEEDED`; a cursor that was not made for this call is `CURSOR_INVALIDATED`. */
  list(call: { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly limit: number | undefined; readonly cursor: string | undefined }): Promise<ViewListResponse>;
  /** Copies a named view over the caller's draft when `expectedDraftVersion` is the draft's version, and answers the draft as it is now. `CONFLICTED_VIEW_VERSION` when it is not. The restore's event is written inside its transaction, so a sink that rejects it leaves the draft as it was and the call answers `AUDIT_UNAVAILABLE`. */
  restore(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly viewId: string; readonly principal: Principal; readonly expectedDraftVersion: number; readonly signal?: AbortSignal }): Promise<RestoreViewResponse>;
  /** Changes the name of a named view when `expectedVersion` is its version; `CONFLICTED_VIEW_VERSION` when it is not. */
  rename(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly viewId: string; readonly principal: Principal; readonly expectedVersion: number; readonly name: string }): Promise<NamedView>;
  /** Deletes a named view when `expectedVersion` is its version, keeping the note with it. A closed or archived investigation is refused before the version is checked; `CONFLICTED_VIEW_VERSION` when it is stale; `NOT_FOUND` for a view that is not the caller's, unknown or already deleted. The draft is not changed. */
  delete(call: ChangeCall & { readonly traceId: string; readonly id: string; readonly viewId: string; readonly principal: Principal; readonly expectedVersion: number; readonly note: string | null }): Promise<DeleteViewResponse>;
}

export interface ViewServiceDeps {
  readonly store: InvestigationStore & ViewStore;
  readonly references: StoredReferences;
  readonly cursors: CursorCodec;
  readonly mapping: MappingModel;
  readonly access: Pick<SourceAccess, 'sourceVersion' | 'requireGrant'>;
  /** Reads stored items again through the gate, for a person something is hidden from. */
  readonly visible: (call: SeenCall) => Promise<readonly StillSeen[]>;
  /** What a signed-in person's draft was read as, which their save must match. */
  readonly basis: DraftBasis;
  /** Takes the events of a view saved, renamed or deleted, which are queued: the change stands when it rejects. */
  readonly audit: AuditSink;
  /** Writes the event of a restore through the restore's own transaction, so the draft is not changed when it cannot be written. */
  readonly restoreAudit: AuditSink;
}

/** The caller's investigation and what their grant on its source says. */
type Own = StoredInvestigation & GrantHeld;

export function createViewService(deps: ViewServiceDeps): ViewService {
  /** The caller's investigation, once the grant on its source is asked for. */
  async function requireOwn(id: string, principal: Principal, traceId: string) {
    const stored = await deps.store.readInvestigation(id, principal.id);
    if (stored === undefined) throw new AppError('NOT_FOUND');
    const held = await deps.access.requireGrant({ traceId, principal, sourceId: stored.investigation.sourceId });
    return { ...stored, ...held };
  }

  const bindingOf = async (stored: Own, principal: Principal): Promise<CursorBinding> => {
    const { id: investigationId } = stored.investigation;
    // a source that is no longer configured has no version for a signed-in person, so no version is a value of its own here rather than a refusal
    const policyVersion = (await deps.access.sourceVersion({ principal, sourceId: stored.investigation.sourceId })) ?? 'refused';
    return { source: null, principal: principal.id, policyVersion, filterHash: investigationId, sort: LIST_SORT, target: LIST_TARGET, targetVersion: '1' };
  };

  /** The owner's investigation, or the refusal a write gets: not found, then the grant, then closed or archived, then a changed source, all before a version guard. */
  async function requireWritable(id: string, principal: Principal, traceId: string): Promise<Own> {
    const stored = await requireOwn(id, principal, traceId);
    const readOnly = readOnlyStatusOf(stored.investigation.status);
    if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
    const changed = sourceChangedRefusal(sourceStateOf(deps.mapping, stored.investigation));
    if (changed !== undefined) throw changed;
    return stored;
  }

  /** A view as it is answered: its name is withheld where a list withholds the made title of its investigation. */
  function answeredView(principal: Principal, { investigation, restriction }: Own, { nameGenerated, ...view }: StoredView): NamedView {
    const { withholds } = withheldOf(deps.mapping, principal, { sourceIds: [investigation.sourceId], restrictedOn: () => restriction !== undefined });
    return { ...view, name: viewNameFor(deps.references, investigation, { name: view.name, nameGenerated }, withholds(investigation)) };
  }

  /** Queued: what was done is done, so a record that is lost is counted by the queue and fails nothing. */
  const recordChange = (action: string, call: ViewCall): Promise<void> => deps.audit.record(viewEvent(action, call)).catch(() => undefined);

  return {
    async save({ traceId, id, principal, expectedDraftVersion, request, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const stored = await requireOwn(id, principal, traceId);
      const readOnly = readOnlyStatusOf(stored.investigation.status);
      if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
      const changed = sourceChangedRefusal(sourceStateOf(deps.mapping, stored.investigation));
      if (changed !== undefined) throw changed;
      const nameGenerated = savedAsGenerated(deps.references, stored.investigation, request.name, request.title !== undefined);
      const result = await deps.store.saveNamedView({
        investigationId: id,
        ownerId: principal.id,
        viewId: uuidv7(),
        expectedDraftVersion,
        name: request.name,
        nameGenerated,
        notes: request.notes,
        beforeWrite,
        title: request.title === undefined || request.expectedInvestigationVersion === undefined ? undefined : { value: request.title, expectedInvestigationVersion: request.expectedInvestigationVersion },
        contentHashOf: ({ layout, queryContext, aiNotes }) => contentHashOf({ layout, queryContext }, request.notes, aiNotes),
      });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'draft-conflict') throw new AppError('CONFLICTED_VIEW_VERSION');
      if (result.outcome === 'investigation-conflict') throw new AppError('CONFLICT');
      await recordChange(SAVE_AUDIT_ACTION, { traceId, principal, sourceId: stored.investigation.sourceId, investigationId: id, viewId: result.view.id });
      const { investigation } = result;
      return {
        view: answeredView(principal, stored, { ...result.view, nameGenerated }),
        draft: result.draft,
        save: result.save,
        ...(investigation === undefined ? {} : { investigation: { title: deps.references.title({ ...stored.investigation, title: investigation.title, titleSource: 'typed' }), version: investigation.version } }),
      };
    },
    async list({ traceId, id, principal, limit, cursor }) {
      if (limit !== undefined && limit < 1) throw new AppError('INVALID_REQUEST');
      if (limit !== undefined && limit > MAX_VIEW_PAGE) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: MAX_VIEW_PAGE });
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const stored = await requireOwn(id, principal, traceId);
      const binding = await bindingOf(stored, principal);
      const position = cursor === undefined ? undefined : positionSchema.safeParse(deps.cursors.verify(cursor, binding));
      if (position !== undefined && !position.success) throw new AppError('CURSOR_INVALIDATED');
      const result = await deps.store.listNamedViews({ investigationId: id, ownerId: principal.id, limit: limit ?? DEFAULT_VIEW_PAGE, after: position?.data });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      return {
        items: result.items.map((view) => answeredView(principal, stored, view)),
        nextCursor: result.next === undefined ? null : deps.cursors.mint(binding, { createdKey: result.next.createdKey, id: result.next.id }),
        count: { value: result.count, quality: 'exact', scope: 'named-views' },
        draft: result.draft,
      };
    },
    async rename({ traceId, id, viewId, principal, expectedVersion, name, beforeWrite }) {
      if (!UUID.test(id) || !UUID.test(viewId)) throw new AppError('NOT_FOUND');
      const stored = await requireWritable(id, principal, traceId);
      const { sourceId } = stored.investigation;
      const result = await deps.store.renameNamedView({ investigationId: id, viewId, ownerId: principal.id, expectedVersion, name, beforeWrite });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'conflict') throw new AppError('CONFLICTED_VIEW_VERSION');
      await recordChange(RENAME_AUDIT_ACTION, { traceId, principal, sourceId, investigationId: id, viewId });
      return answeredView(principal, stored, result.view);
    },
    async delete({ traceId, id, viewId, principal, expectedVersion, note, beforeWrite }) {
      if (!UUID.test(id) || !UUID.test(viewId)) throw new AppError('NOT_FOUND');
      const { investigation, restriction } = await requireWritable(id, principal, traceId);
      const { sourceId } = investigation;
      const result = await deps.store.deleteNamedView({ investigationId: id, viewId, ownerId: principal.id, expectedVersion, note: note === null || note === '' ? null : note, shownAlike: alikeFor(restrictedViewFor(deps.mapping, sourceId, restriction)), beforeWrite });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'conflict') throw new AppError('CONFLICTED_VIEW_VERSION');
      await recordChange(DELETE_AUDIT_ACTION, { traceId, principal, sourceId, investigationId: id, viewId });
      return { id: result.id, version: result.version, deletedAt: result.deletedAt, draft: result.draft, save: result.save, count: { value: result.count, quality: 'exact', scope: 'named-views' } };
    },
    async restore({ traceId, id, viewId, principal, expectedDraftVersion, signal, beforeWrite }) {
      if (!UUID.test(id) || !UUID.test(viewId)) throw new AppError('NOT_FOUND');
      const stored = await requireOwn(id, principal, traceId);
      const readOnly = readOnlyStatusOf(stored.investigation.status);
      if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
      const changed = sourceChangedRefusal(sourceStateOf(deps.mapping, stored.investigation));
      if (changed !== undefined) throw changed;
      const { sourceId } = stored.investigation;
      const restricted = restrictedViewFor(deps.mapping, sourceId, stored.restriction);
      /** The documents as they are answered, from the view's own as stored. */
      const answered = (documents: ViewDocuments) => {
        const wholeLayout = layoutDocumentSchema.parse(documents.layout);
        const wholeContext = queryContextDocumentSchema.parse(documents.queryContext);
        const storedContext = restricted?.queryContext(wholeContext) ?? wholeContext;
        return { layout: deps.references.layout(sourceId, restricted?.layout(wholeLayout) ?? wholeLayout), queryContext: deps.references.queryContext(sourceId, storedContext), storedFilters: storedContext.filters };
      };
      // for a person something is hidden from, what the view holds is read again before the restore, so a refusal there changes nothing
      let checked: { readonly held: ReturnType<typeof answered>; readonly seen: StillSeen } | undefined;
      if (stored.restriction !== undefined) {
        const view = await deps.store.readNamedViewDocuments(id, viewId, principal.id);
        if (view === undefined) throw new AppError('NOT_FOUND');
        const held = answered(view);
        const [seen = 'withheld'] = await deps.visible({ traceId, principal, sourceId, restriction: stored.restriction, sets: [{ start: startOf(deps.references, stored.investigation, restricted), layout: held.layout, queryContext: held.queryContext }], ...(signal === undefined ? {} : { signal }) });
        checked = { held: { ...held, ...onlySeen(held, seen) }, seen };
      }
      const result = await deps.store.restoreNamedView({
        investigationId: id,
        viewId,
        ownerId: principal.id,
        expectedDraftVersion,
        shownAlike: alikeFor(restricted),
        // the person is looked at with the rows locked, and before the event, so a refusal writes neither
        beforeCommit: async (restored, transaction) => {
          await beforeWrite?.();
          await recordViewRestore(deps.restoreAudit, { traceId, principal, sourceId: restored, investigationId: id, viewId }, transaction);
        },
      });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'read-only') throw readOnlyRefusal(result.status);
      if (result.outcome === 'draft-conflict') throw new AppError('CONFLICTED_VIEW_VERSION');
      const { layout, queryContext, storedFilters } = checked?.held ?? answered(result.draft);
      const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
      // the check compares the mapping only; the stored hash is the one the restore wrote, the view's own
      const reviewed = source === undefined ? { queryContext } : reviewedFilters(restricted?.source ?? source, result.mappingHash !== source.configHash, storedFilters, queryContext);
      const mappingChange = 'mappingChange' in reviewed && checked?.seen !== 'withheld' ? reviewed.mappingChange : undefined;
      const answeredContext = checked?.seen === 'withheld' ? queryContext : reviewed.queryContext;
      const basis =
        stored.mark === undefined
          ? undefined
          : deps.basis({
              mark: stored.mark,
              investigationId: id,
              stored: asKept({ layout: layoutDocumentSchema.parse(result.draft.layout), queryContext: queryContextDocumentSchema.parse(result.draft.queryContext) }, (filters) => deps.references.keptFilters(sourceId, filters)),
              answered: { layout, queryContext: answeredContext },
            });
      const accessChanged = narrowedSince(result.draft.access, stored.mark?.record);
      return { ...markFields(stored.mark), ...(basis === undefined ? {} : { basis }), ...(accessChanged ? { accessChanged } : {}), draft: { version: result.draft.version, layout, queryContext: answeredContext, notes: result.draft.notes, basedOnViewId: result.draft.basedOnViewId }, save: { state: 'saved', savedAt: result.savedAt }, ...(mappingChange === undefined ? {} : { mappingChange }) };
    },
  };
}
