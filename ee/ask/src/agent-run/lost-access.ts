import { ExtensionRefusal, type AuditEvent, type ExtensionRequest } from '@neburyx/contracts';

export const RUN_STATUS_READ_ACTION = 'agent.run.status.read';
export const RUN_CANCEL_ACTION = 'agent.run.cancel';

/**
 * A run is answered and stopped only while its person holds the grant of its source, one since removed included. Without it the one `NOT_FOUND`, with one `denied` event of the route's action: queued, so the refusal stands when it cannot be stored.
 */
export async function requireRunGrant(request: ExtensionRequest, investigation: { readonly id: string; readonly sourceId: string }, action: string, runId: string): Promise<void> {
  if (request.sourceGranted === undefined) throw new Error('the request cannot tell whether the source is granted');
  if (await request.sourceGranted(investigation.sourceId)) return;
  const event: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, action, result: 'denied', sourceId: investigation.sourceId, investigationId: investigation.id, resourceType: 'agent-run', resourceRef: runId, traceId: request.traceId };
  await request.audit.record(event).catch(() => request.audit.failed?.(event));
  throw new ExtensionRefusal({ code: 'NOT_FOUND' });
}

/**
 * For a stored read that is about to say it cannot be shown, or to show less: queues `denied` when the person may no longer read the source, or, for a record made with values, may no longer read it without the mask.
 * A check that throws is a fault and no decision about the person: a refused read is recorded `failed`, one that is `stillShown` not at all. The answer is the same whether or not the event can be written.
 */
export async function recordLostAccess(
  request: Pick<ExtensionRequest, 'audit' | 'principalId' | 'principalRole' | 'traceId' | 'sourceReadable' | 'mayReveal'>,
  sourceId: string,
  event: Pick<AuditEvent, 'action' | 'investigationId' | 'resourceType' | 'resourceRef'>,
  { madeMasked = true, stillShown = false }: { readonly madeMasked?: boolean; readonly stillShown?: boolean } = {},
): Promise<void> {
  let result: AuditEvent['result'];
  try {
    const kept = (await request.sourceReadable?.(sourceId)) !== false && (madeMasked || (await request.mayReveal?.(sourceId)) !== false);
    if (kept) return;
    result = 'denied';
  } catch {
    if (stillShown) return;
    result = 'failed';
  }
  const recorded: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, result, sourceId, traceId: request.traceId, ...event };
  await request.audit.record(recorded).catch(() => request.audit.failed?.(recorded));
}
