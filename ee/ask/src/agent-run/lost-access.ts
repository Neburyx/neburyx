import { ExtensionRefusal, rethrowRulesFailure, type AuditEvent, type ExtensionRequest } from '@neburyx/contracts';

export const RUN_STATUS_READ_ACTION = 'agent.run.status.read';
export const RUN_CANCEL_ACTION = 'agent.run.cancel';

async function requireGrant(request: ExtensionRequest, investigation: { readonly id: string; readonly sourceId: string }, refused: Pick<AuditEvent, 'action' | 'resourceType' | 'resourceRef'>): Promise<void> {
  if (request.sourceGranted === undefined) throw new Error('the request cannot tell whether the source is granted');
  if (await request.sourceGranted(investigation.sourceId, refused.action)) return;
  const event: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, result: 'denied', sourceId: investigation.sourceId, investigationId: investigation.id, traceId: request.traceId, ...refused };
  await request.audit.record(event).catch(() => request.audit.failed?.(event));
  throw new ExtensionRefusal({ code: 'NOT_FOUND' });
}

/**
 * A run and its checked list are answered, and a run stopped, only while the person holds the grant of its source, one since removed included. Without it the one `NOT_FOUND`, with one `denied` event of the route's action: queued, so the refusal
 * stands when it cannot be stored.
 */
export const requireRunGrant = (request: ExtensionRequest, investigation: { readonly id: string; readonly sourceId: string }, action: string, runId: string): Promise<void> => requireGrant(request, investigation, { action, resourceType: 'agent-run', resourceRef: runId });

/** As `requireRunGrant`, for the saved list of an investigation: nothing of it is looked for without the grant, so the event names no list. */
export const requireListGrant = (request: ExtensionRequest, investigation: { readonly id: string; readonly sourceId: string }, action: string): Promise<void> => requireGrant(request, investigation, { action, resourceType: 'checked-list' });

/**
 * For a stored read that is about to say it cannot be shown, or to show less: queues `denied` when the person may no longer read the source, or, for a record made with values, may no longer read it without the mask.
 * A check that throws is a fault and no decision about the person: a refused read is recorded `failed`, one that is `stillShown` not at all. The answer is the same whether or not the event can be written.
 * A failure of the type rules is the exception: it is thrown as it is, after the same event.
 */
export async function recordLostAccess(
  request: Pick<ExtensionRequest, 'audit' | 'principalId' | 'principalRole' | 'traceId' | 'sourceReadable' | 'mayReveal'>,
  sourceId: string,
  event: Pick<AuditEvent, 'action' | 'investigationId' | 'resourceType' | 'resourceRef'>,
  { madeMasked = true, stillShown = false }: { readonly madeMasked?: boolean; readonly stillShown?: boolean } = {},
): Promise<void> {
  let result: AuditEvent['result'];
  let failure: unknown;
  try {
    const kept = (await request.sourceReadable?.(sourceId)) !== false && (madeMasked || (await request.mayReveal?.(sourceId)) !== false);
    if (kept) return;
    result = 'denied';
  } catch (error) {
    if (stillShown) {
      rethrowRulesFailure(error);
      return;
    }
    result = 'failed';
    failure = error;
  }
  const recorded: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, result, sourceId, traceId: request.traceId, ...event };
  await request.audit.record(recorded).catch(() => request.audit.failed?.(recorded));
  rethrowRulesFailure(failure);
}
