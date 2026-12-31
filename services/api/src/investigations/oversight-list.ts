import { createHash } from 'node:crypto';
import { DEFAULT_INVESTIGATION_LIST_LIMIT, MAX_INVESTIGATION_LIST_LIMIT, type OversightListItem, type OversightListResponse, type InvestigationSave } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { InvestigationStore, OwnedListedInvestigation } from '../db/investigations-repository.js';
import type { MappingModel } from '../mapping/model.js';
import { personDecisionOf, type AuditSink, type PolicyProvider, type Principal } from '../seams/seams.js';
import { LIST_SORT, listPositionSchema, shown, type InvestigationListCall } from './investigation-service.js';
import type { SourceAccess } from './source-access.js';
import type { StoredReferences } from './stored-references.js';
import { withheldOf } from './withheld-rows.js';
import { restrictedViewFor } from './restricted-view.js';
import { alikeFor, answeredSave } from './shown-save.js';
import type { DeletedRetention } from '../settings/day-retention.js';

const OVERSIGHT_LIST_ACTION = 'investigation.list.oversight';
const OVERSIGHT_LIST_TARGET = 'GET /v1/investigations?oversight=true';

export interface AdministratorCheck {
  readonly policy: PolicyProvider;
  /** Where a refusal is recorded; it releases nothing, so it is not waited on. */
  readonly refusalAudit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
}

/** Oversight is the Administrator's alone: anyone else is `ACCESS_DENIED`, recorded, before anything is read. */
export async function requireAdministrator(deps: AdministratorCheck, { principal, traceId, action }: { readonly principal: Principal; readonly traceId: string; readonly action: string }): Promise<void> {
  let decision;
  try {
    decision = await personDecisionOf(deps.policy, { principal });
  } catch {
    // whatever the policy throws is answered as one fault, so it never chooses the response
    deps.logger.warn({ event: 'identity.capability_check_failed', traceId }, 'what the person may do could not be read; the request is not run');
    throw new AppError('INTERNAL_ERROR');
  }
  if (decision.allowed && principal.role === 'administrator') return;
  await deps.refusalAudit.record({ actorId: principal.id, actorRole: principal.role, action, result: 'denied', traceId }).catch(() => undefined);
  throw new AppError('ACCESS_DENIED');
}

export type OversightList = (call: InvestigationListCall & { readonly traceId: string }) => Promise<OversightListResponse>;

interface OversightListDeps extends AdministratorCheck {
  readonly cursors: CursorCodec;
  readonly store: InvestigationStore;
  readonly mapping: MappingModel;
  readonly retention: DeletedRetention;
  readonly access: SourceAccess;
  readonly references: StoredReferences;
  /** The durable sink: a page is answered only once its event is stored. */
  readonly audit: AuditSink;
}

/** Every undeleted investigation on the sources an Administrator holds a grant for, whoever owns it. */
export function createOversightList(deps: OversightListDeps): OversightList {
  /** `save` is the save state the caller is answered, which only their own row carries. */
  function itemOf(row: OwnedListedInvestigation, principal: Principal, without: boolean, save: InvestigationSave): OversightListItem {
    const { version, ...investigation } = shown(deps.mapping, deps.references, row, undefined, without ? 'withheld' : undefined);
    const listed = { ...investigation, sourceAlias: row.sourceAlias, owner: { name: row.ownerName } };
    return row.ownerId === principal.id ? { ...listed, version, save, access: 'owner' } : { ...listed, access: 'oversight' };
  }

  return async ({ traceId, principal, limit = DEFAULT_INVESTIGATION_LIST_LIMIT, cursor, status = 'open', deleted = false, sourceId, text }) => {
    if (principal.grantsVersion === undefined || deleted || limit < 1) throw new AppError('INVALID_REQUEST');
    if (limit > MAX_INVESTIGATION_LIST_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: MAX_INVESTIGATION_LIST_LIMIT });
    await requireAdministrator(deps, { principal, traceId, action: OVERSIGHT_LIST_ACTION });
    // as for the own list: no connection is held while the policy answers
    const liveIds = await deps.store.readLibrary((reader) => reader.listInvestigationSourceIds(null));
    // the answer counts the caller's deleted investigations, so their sources are decided too
    const ownDeletedIds = await deps.store.readLibrary((reader) => reader.listDeletedInvestigationSourceIds(principal.id));
    const access = await deps.access.list({ principal, sourceIds: [...new Set([...liveIds, ...ownDeletedIds])] });
    const sourceIds = access.sourceIds.filter((id) => liveIds.includes(id));
    const binding: CursorBinding = { source: null, principal: principal.id, policyVersion: access.version, filterHash: createHash('sha256').update(JSON.stringify([status, sourceId ?? null, text ?? null])).digest('hex'), sort: LIST_SORT, target: OVERSIGHT_LIST_TARGET, targetVersion: '1' };
    const position = cursor === undefined ? undefined : listPositionSchema.safeParse(deps.cursors.verify(cursor, binding));
    if (position !== undefined && !position.success) throw new AppError('CURSOR_INVALIDATED');
    const withheld = withheldOf(deps.mapping, principal, access);
    const days = await deps.retention.shown();
    const page = await deps.store.readLibrary(async (reader): Promise<OversightListResponse> => {
      const filters = { ownerId: null, sourceIds, status, sourceId, text, withheld: withheld.rows };
      const found = await reader.listInvestigations({ ...filters, limit: limit + 1, after: position?.data });
      const matching = await reader.countMatching(filters);
      const counts = await reader.countInvestigations({ ownerId: null, sourceIds });
      const own = { ownerId: principal.id, sourceIds: access.sourceIds };
      const views = await reader.countNamedViews(own);
      const all = await reader.countEveryInvestigation(own);
      const rows = found.slice(0, limit);
      const last = rows.at(-1);
      const items: OversightListItem[] = [];
      for (const row of rows) {
        const restricted = row.ownerId === principal.id ? restrictedViewFor(deps.mapping, row.sourceId, access.restrictionOn(row.sourceId)) : undefined;
        items.push(itemOf(row, principal, withheld.withholds(row), await answeredSave(row.save, alikeFor(restricted), () => reader.readSaveBasis(row.id, principal.id))));
      }
      return {
        ...(days === undefined ? {} : { retention: { deletedInvestigationsDays: days } }),
        items,
        nextCursor: found.length > limit && last !== undefined ? deps.cursors.mint(binding, { editedKey: last.lastEditedKey, id: last.id }) : null,
        matching: { value: matching, quality: 'exact', scope: 'investigations-matching' },
        counts: {
          investigations: { value: counts.investigations, quality: 'exact', scope: 'investigations' },
          sources: { value: counts.sources, quality: 'exact', scope: 'investigation-sources' },
          all: { value: all, quality: 'exact', scope: 'all-investigations' },
          savedViews: { count: { value: views.views, quality: 'exact', scope: 'named-views' }, lastEditedAt: views.lastEditedAt },
        },
      };
    });
    // the source filter is recorded only where this list may show that source, so the event never says one exists that the caller was not granted
    const recorded = sourceId !== undefined && (sourceIds.includes(sourceId) || access.versionOf(sourceId) !== undefined);
    await recordDelivery(deps.audit, { actorId: principal.id, actorRole: principal.role, action: OVERSIGHT_LIST_ACTION, result: 'success', traceId, ...(recorded ? { sourceId } : {}), detail: { oversightList: { status, rows: page.items.length } } }, deps.logger);
    return page;
  };
}
