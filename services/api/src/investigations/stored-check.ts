import { COMMUNITY_POLICY_VERSION, sameAllowance, type ExtensionRequest } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { READ_REFS_AUDIT_ACTION } from '../graph/read-refs-service.js';
import type { Principal } from '../seams/seams.js';
import type { InvestigationService } from './investigation-service.js';
import type { SourceAccess } from './source-access.js';
import { createReferenceCheck, type VisibleItemsDeps } from './visible-items.js';

interface StoredCheckDeps extends VisibleItemsDeps {
  readonly investigations: Pick<InvestigationService, 'stored'>;
  readonly access: Pick<SourceAccess, 'requireView'>;
}

/**
 * Whether copies kept of an investigation's source may still be served to the person: nothing of a source since removed or re-pointed, and where their access hides a type, only a copy whose elements all read again through the gate.
 * With no sign-in nothing is asked.
 */
export function createStoredCheck(deps: StoredCheckDeps): (context: { readonly traceId: string; readonly principal: Principal; readonly signal?: AbortSignal; readonly auditAction?: string }) => NonNullable<ExtensionRequest['checkStored']> {
  const check = createReferenceCheck(deps);
  return ({ traceId, principal, signal, auditAction }) =>
    async ({ investigationId, sourceId, madeUnder, rejectUnfinished }, copies) => {
      const asked = copies.map((): 'checked' => 'checked');
      if (madeUnder === COMMUNITY_POLICY_VERSION) return { restricted: false, sourceChanged: false, copies: asked };
      const { investigation } = await deps.investigations.stored({ id: investigationId, principal });
      if (investigation.sourceId !== sourceId) throw new AppError('NOT_FOUND');
      if (investigation.sourceState !== 'available') return { restricted: false, sourceChanged: true, copies: copies.map(() => 'unchecked') };
      if (copies.length === 0) return { restricted: false, sourceChanged: false, copies: [] };
      const { view, policyVersion } = await deps.access.requireView({ traceId, principal, sourceId, auditAction: auditAction ?? READ_REFS_AUDIT_ACTION });
      if (!sameAllowance(madeUnder, policyVersion)) throw new AppError('CONFLICT', { reason: 'read-access-changed' });
      const { restriction } = view;
      if (restriction === undefined) return { restricted: false, sourceChanged: false, copies: asked };
      let unfinished: AppError | undefined;
      const answered = await check({
        traceId,
        principal,
        sourceId,
        restriction,
        judgedUnder: policyVersion,
        ...(auditAction === undefined ? {} : { auditAction }),
        copies,
        ...(signal === undefined ? {} : { signal }),
        onUnchecked: (failure) => {
          unfinished = failure;
        },
      });
      if (rejectUnfinished === true && unfinished !== undefined) throw unfinished;
      return { restricted: true, sourceChanged: false, copies: answered };
    };
}
