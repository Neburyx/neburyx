import { LOOKUP_APPROVAL_MINUTES, LOOKUP_NOT_SENT_REASON, allowanceOf, type AnswerTags, type GraphNode, type LookupPrepareRequest, type LookupPrepareResponse } from '@neburyx/contracts';
import type { LookupApprovalStore } from '../db/lookup-approvals-repository.js';
import type { InvestigationStore } from '../db/investigations-repository.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { EntityReader } from '../entities/entity-reader.js';
import { AppError } from '../errors.js';
import { uuidv7 } from '../identity/uuid.js';
import { sourceStateOf, type ChangeCall } from '../investigations/investigation-service.js';
import { readOnlyRefusal, readOnlyStatusOf, sourceChangedRefusal } from '../investigations/read-only.js';
import type { MappingModel } from '../mapping/model.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import { issueApproval, sourceMarkOf, MAX_OUTSTANDING_APPROVALS } from './approval.js';
import { buildPayload } from './payload.js';
import type { LookupRegistry } from './registry.js';
import type { LookupRunning } from './running.js';

const LOOKUP_APPROVAL_AUDIT_ACTION = 'lookup.approval';
const LOOKUP_PREPARE_AUDIT_ACTION = 'lookup.prepare';

interface PrepareCall extends ChangeCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly request: LookupPrepareRequest;
  readonly signal?: AbortSignal;
}

export interface LookupPreparer {
  prepare(call: PrepareCall): Promise<LookupPrepareResponse>;
}

interface Deps {
  readonly registry: LookupRegistry;
  readonly mapping: MappingModel;
  readonly store: Pick<InvestigationStore, 'readInvestigation'> & LookupApprovalStore;
  readonly entities: EntityReader;
  readonly access: SourceAccess;
  /** What the answer says of its source, from the decisions of this request. */
  readonly answerTagsFor?: (principal: Principal, sourceId: string) => AnswerTags;
  readonly running: LookupRunning;
  readonly sign: (text: string) => string;
  readonly refusalAudit: AuditSink;
  readonly now?: () => number;
}

/** Reads one subject through the gate as the viewer may see it and answers exactly what would be sent where; nothing leaves, and no value is kept anywhere but in the answer. */
export function createLookupPreparer(deps: Deps): LookupPreparer {
  const now = deps.now ?? Date.now;
  return {
    async prepare(call) {
      const { request, principal } = call;
      if (deps.running.isRunning(principal.id)) throw new AppError('CONFLICT', { reason: 'lookup-running' });
      const destination = deps.registry.get(request.destinationId);
      if (destination === undefined) throw new AppError('NOT_FOUND');
      const stored = await deps.store.readInvestigation(request.investigationId, principal.id);
      if (stored === undefined) throw new AppError('NOT_FOUND');
      const readOnly = readOnlyStatusOf(stored.investigation.status);
      if (readOnly !== undefined) throw readOnlyRefusal(readOnly);
      const changed = sourceChangedRefusal(sourceStateOf(deps.mapping, stored.investigation));
      if (changed !== undefined) throw changed;
      const { sourceId } = stored.investigation;
      const { entityType, stableId } = request.ref;
      // a type the person may not see is not there, whether or not a destination takes it: asked before the destination says what it takes
      const asked = { traceId: call.traceId, principal, sourceId, auditAction: LOOKUP_PREPARE_AUDIT_ACTION };
      const { view, policyVersion, masksValues } = await deps.access.requireView(asked);
      if (view.restriction !== undefined && !view.source.entities.some((entity) => entity.type === entityType)) await deps.access.refuseHidden(asked);
      if (!destination.fields.some((field) => field.entityType === entityType)) throw new AppError('INVALID_REQUEST', { reason: 'lookup-entity-not-taken' });
      const mask = request.mask === true;
      // a subject the person may not read, one outside the investigation's source and one that does not exist are one answer: the reader says NOT_FOUND for all three
      const node: GraphNode = await deps.entities.read({ traceId: call.traceId, principal, sourceId, entityType, stableId, mask, rate: 'count', plannedFrom: { restriction: view.restriction, mask: masksValues(mask), policyVersion }, ...(call.signal === undefined ? {} : { signal: call.signal }) });
      const built = buildPayload(destination, node);
      if (built.entries.length === 0) throw new AppError('INVALID_REQUEST', { reason: 'lookup-nothing-to-send' });
      const at = now();
      const approvalId = uuidv7(at);
      const { token, expiresAtMs } = issueApproval(deps.sign, { approvalId, actorId: principal.id, investigationId: request.investigationId, sourceId, entityType, stableId, destinationId: destination.id, mask, payloadHash: built.hash, destinationDigest: destination.digest, policyVersion: allowanceOf(policyVersion), sourceMark: sourceMarkOf(deps.sign, stored.investigation.sourceIdentityHash) }, at);
      const { usedUp } = await deps.store.addLookupApproval({ id: approvalId, actorId: principal.id, investigationId: request.investigationId, sourceId, expiresAtMs }, at, MAX_OUTSTANDING_APPROVALS, call.beforeWrite);
      for (const id of usedUp) {
        // an approval used up to make room expired unused: nothing left, so the event is queued and a loss of it never changes the answer
        await deps.refusalAudit.record({ actorId: principal.id, actorRole: principal.role, action: LOOKUP_APPROVAL_AUDIT_ACTION, result: 'refused', sourceId, investigationId: request.investigationId, resourceType: 'lookup-approval', resourceRef: id, traceId: call.traceId, detail: { lookup: { phase: 'approval', reason: 'used-up' } } }).catch(() => undefined);
      }
      return {
        approvalId,
        approvalToken: token,
        approvalMinutes: LOOKUP_APPROVAL_MINUTES,
        destination: { id: destination.id, label: destination.label, host: destination.host },
        subject: { label: node.display.title },
        payload: built.entries.map((entry) => ({ parameter: entry.parameter, value: entry.value })),
        notSent: built.notSent.map((parameter) => ({ parameter, reason: LOOKUP_NOT_SENT_REASON })),
        ...deps.answerTagsFor?.(principal, sourceId),
      };
    },
  };
}
