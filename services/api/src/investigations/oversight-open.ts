import { oversightOpenResponseSchema, queryContextDocumentSchema, type OversightOpenResponse } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import type { InvestigationStore } from '../db/investigations-repository.js';
import { AppError } from '../errors.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import type { InvestigationService } from './investigation-service.js';
import { requireAdministrator, type AdministratorCheck } from './oversight-list.js';
import type { GrantCheck } from './source-access.js';
import type { StoredReferences } from './stored-references.js';

const OVERSIGHT_OPEN_ACTION = 'investigation.open.oversight';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An ID no configured source has. */
const NO_SOURCE = '';

/** `signal` is aborted when the client gives up the request, which ends the check of what a restricted person may see. */
export type OversightOpen = (call: { readonly traceId: string; readonly id: string; readonly principal: Principal; readonly signal?: AbortSignal }) => Promise<OversightOpenResponse>;

interface OversightOpenDeps extends AdministratorCheck {
  readonly store: InvestigationStore;
  /** A filter on personal data holds values of it, which the person reading may not be shown: the whole filter is left out, and is not listed as dropped. */
  readonly references: Pick<StoredReferences, 'keptFilters'>;
  readonly access: GrantCheck;
  readonly investigations: Pick<InvestigationService, 'answerFor'>;
  /** The durable sink: neither the investigation nor a not-found is sent before its event is stored. */
  readonly audit: AuditSink;
}

/** Another person's investigation, read-only: recorded before it is shown or refused, and nothing stored of it changes. */
export function createOversightOpen(deps: OversightOpenDeps): OversightOpen {
  return async ({ traceId, id, principal, signal }) => {
    if (principal.grantsVersion === undefined) throw new AppError('INVALID_REQUEST');
    await requireAdministrator(deps, { principal, traceId, action: OVERSIGHT_OPEN_ACTION });
    const target = UUID.test(id) ? await deps.store.readOversightTarget(id) : undefined;
    // the caller's own is read as their own, and never under oversight
    const sourceId = target?.ownerId === principal.id ? undefined : target?.sourceId;
    // asked when there is nothing to open too, so that a policy that fails answers both alike
    const held = await deps.access.heldGrant({ traceId, principal, sourceId: sourceId ?? NO_SOURCE });
    // the documents are read only under a grant, so what they hold does not change how long a refusal takes
    const found = sourceId === undefined || held === undefined ? undefined : await deps.store.readForOversight(id);
    if (found === undefined || held === undefined) {
      const refusal = sourceId !== undefined && held === undefined ? { result: 'denied' as const, sourceId } : { result: 'refused' as const };
      await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: OVERSIGHT_OPEN_ACTION, ...refusal, traceId }, deps.logger);
      throw new AppError('NOT_FOUND');
    }
    const { investigation: row, ownerName } = found;
    await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: OVERSIGHT_OPEN_ACTION, result: 'success', sourceId: row.sourceId, investigationId: row.id, resourceType: 'user', resourceRef: row.ownerId, traceId }, deps.logger);
    const saved = queryContextDocumentSchema.parse(found.queryContext);
    const queryContext = { ...saved, filters: deps.references.keptFilters(row.sourceId, saved.filters) };
    const answer = await deps.investigations.answerFor({
      traceId,
      principal,
      held,
      ...(signal === undefined ? {} : { signal }),
      // the notes of the owner are not part of what is read, and there is no draft of the reader's to hold a version
      stored: { investigation: row, draft: { id: row.id, version: 1, layout: found.layout, queryContext, notes: '', basedOnViewId: null, mappingHash: found.mappingHash }, savedAt: null },
    });
    const { version: _version, ...investigation } = answer.investigation;
    return oversightOpenResponseSchema.parse({
      investigation: { ...investigation, owner: { name: ownerName }, access: 'oversight' },
      layout: answer.draft.layout,
      queryContext: answer.draft.queryContext,
      ...(answer.unmapped === undefined ? {} : { unmapped: answer.unmapped }),
      ...(answer.mappingChange === undefined ? {} : { mappingChange: answer.mappingChange }),
      ...(answer.access === undefined ? {} : { access: answer.access, reusable: answer.reusable }),
    });
  };
}
