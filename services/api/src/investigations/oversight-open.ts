import { oversightOpenResponseSchema, queryContextDocumentSchema, type OversightOpenResponse, type QueryContextDocument } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import type { InvestigationStore } from '../db/investigations-repository.js';
import { AppError } from '../errors.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import type { InvestigationService } from './investigation-service.js';
import { requireAdministrator, type AdministratorCheck } from './oversight-list.js';
import type { SourceAccess } from './source-access.js';

const OVERSIGHT_OPEN_ACTION = 'investigation.open.oversight';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type OversightOpen = (call: { readonly traceId: string; readonly id: string; readonly principal: Principal }) => Promise<OversightOpenResponse>;

interface OversightOpenDeps extends AdministratorCheck {
  readonly store: InvestigationStore;
  readonly mapping: MappingModel;
  readonly access: SourceAccess;
  readonly investigations: Pick<InvestigationService, 'answerFor'>;
  /** The durable sink: nothing of the investigation is sent before its event is stored. */
  readonly audit: AuditSink;
}

/** A filter on personal data holds values of it, which the person reading may not be shown: the whole filter is left out, and is not listed as dropped. */
function withoutPersonalFilters(source: SourceModel | undefined, queryContext: QueryContextDocument): QueryContextDocument {
  const personal = (entry: QueryContextDocument['filters']['properties'][number]): boolean =>
    (source?.entities ?? []).some((type) => (entry.type === undefined || (entry.on === 'entity' && entry.type === type.type)) && type.pii.includes(entry.key));
  return { ...queryContext, filters: { ...queryContext.filters, properties: queryContext.filters.properties.filter((entry) => !personal(entry)) } };
}

/** Another person's investigation, read-only: recorded before it is shown, and nothing stored of it changes. */
export function createOversightOpen(deps: OversightOpenDeps): OversightOpen {
  return async ({ traceId, id, principal }) => {
    if (principal.grantsVersion === undefined) throw new AppError('INVALID_REQUEST');
    await requireAdministrator(deps, { principal, traceId, action: OVERSIGHT_OPEN_ACTION });
    if (!UUID.test(id)) throw new AppError('NOT_FOUND');
    const found = await deps.store.readForOversight(id);
    // the caller's own is read as their own, and never under oversight
    if (found === undefined || found.investigation.ownerId === principal.id) throw new AppError('NOT_FOUND');
    const { investigation: row, ownerName } = found;
    const held = await deps.access.requireGrant({ traceId, principal, sourceId: row.sourceId, auditAction: OVERSIGHT_OPEN_ACTION, refusesUnrecorded: true });
    await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: OVERSIGHT_OPEN_ACTION, result: 'success', sourceId: row.sourceId, investigationId: row.id, resourceType: 'user', resourceRef: row.ownerId, traceId }, deps.logger);
    const source = deps.mapping.sources.find((candidate) => candidate.id === row.sourceId);
    const queryContext = withoutPersonalFilters(source, queryContextDocumentSchema.parse(found.queryContext));
    const answer = await deps.investigations.answerFor({
      traceId,
      principal,
      held,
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
