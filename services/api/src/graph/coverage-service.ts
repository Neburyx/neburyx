import { COVERAGE_SCOPE, type CoverageEntity, type CoverageResponse } from '@neburyx/contracts';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import { viewChanged } from '../gate/planned-from.js';
import { degreePreviewBoundedTemplate } from '../gate/templates/degree-preview.js';
import type { PlannedFrom } from '../gate/types.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import type { DegreeVerdicts } from '../source-test/usability.js';
import { notRetrievedOf, uncountedOf } from './coverage-sum.js';
import type { DegreeCache } from './degree-cache.js';

export interface CoverageCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly mask: boolean;
  readonly entities: readonly CoverageEntity[];
  /** False when the caller has already counted the request it is part of. */
  readonly countRate?: boolean;
  /** The view a caller planned from: a decision that no longer answers as it did for it throws `CONFLICT`. */
  readonly plannedFrom?: PlannedFrom;
}

export interface CoverageService {
  coverage(call: CoverageCall): Promise<CoverageResponse>;
}

interface CoverageDeps {
  readonly access: SourceAccess;
  readonly verdicts: DegreeVerdicts;
  readonly audit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
  readonly cache?: { readonly store: DegreeCache };
}

export function createCoverageService(deps: CoverageDeps): CoverageService {
  return {
    async coverage(call) {
      if (call.entities.some((entity) => entity.ref.sourceId !== call.sourceId)) throw new AppError('SOURCE_MISMATCH');
      if (new Set(call.entities.map((entity) => `${entity.ref.entityType}\u0000${entity.ref.stableId}`)).size !== call.entities.length) throw new AppError('INVALID_REQUEST');
      const asked = { traceId: call.traceId, principal: call.principal, sourceId: call.sourceId, auditAction: degreePreviewBoundedTemplate.auditAction };
      const { policyVersion, view, masksValues } = await deps.access.requireView({ ...asked, ...(call.countRate === false ? {} : { rate: 'count' as const }) });
      const mask = masksValues(call.mask);
      if (call.plannedFrom !== undefined && viewChanged(call.plannedFrom, { restriction: view.restriction, mask, policyVersion })) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
      const { source } = view;
      if (call.entities.some((entity) => !source.entities.some((known) => known.type === entity.ref.entityType))) await deps.access.refuseType(asked, view);
      // a count made from whole previews includes what is hidden from this person, and one kept from before the restriction still does
      if (view.allowlist.hidden !== undefined) {
        await recordRead(deps, call);
        return { notRetrieved: { quality: 'unknown', scope: COVERAGE_SCOPE }, uncounted: call.entities.length };
      }
      const cache = deps.cache;
      const revision = deps.verdicts.revisionOf(call.sourceId);
      const parts = call.entities.map((entity) => ({
        loadedRelationships: entity.loadedRelationships,
        loadedQuality: entity.loadedQuality,
        preview: cache?.store.getForCoverage({ sourceId: call.sourceId, configHash: source.configHash, principalId: call.principal.id, role: call.principal.role, policyVersion, entityType: entity.ref.entityType, stableId: entity.ref.stableId, mask, verdictRevision: revision }),
      }));
      const response = { notRetrieved: notRetrievedOf(parts), uncounted: uncountedOf(parts) };
      await recordRead(deps, call);
      return response;
    },
  };
}

async function recordRead(deps: CoverageDeps, call: CoverageCall): Promise<void> {
  await recordDelivery(deps.audit, { actorId: call.principal.id, actorRole: call.principal.role, action: degreePreviewBoundedTemplate.auditAction, result: 'success', sourceId: call.sourceId, traceId: call.traceId }, deps.logger);
}
