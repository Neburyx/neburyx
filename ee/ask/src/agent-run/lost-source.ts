import type { AuditEvent, ExtensionRequest } from '@neburyx/contracts';

/**
 * For a stored read that is about to say it cannot be shown, or to show less: queues `denied` when the person may no longer read the source. A read that is refused is `denied` when that cannot be told either; one that is
 * `stillShown` only when it is certain. The answer is the same whether or not the event can be written.
 */
export async function recordLostSource(request: Pick<ExtensionRequest, 'audit' | 'principalId' | 'principalRole' | 'traceId' | 'sourceReadable'>, sourceId: string, event: Pick<AuditEvent, 'action' | 'investigationId' | 'resourceType' | 'resourceRef'>, { stillShown = false } = {}): Promise<void> {
  const lost = await request.sourceReadable?.(sourceId).then(
    (readable) => !readable,
    () => !stillShown,
  );
  if (lost !== true) return;
  const denied: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, result: 'denied', sourceId, traceId: request.traceId, ...event };
  await request.audit.record(denied).catch(() => request.audit.failed?.(denied));
}
