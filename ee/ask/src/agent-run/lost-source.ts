import type { AuditEvent, ExtensionRequest } from '@neburyx/contracts';

/** For a stored read that is about to say it cannot be shown, or to show less: queues `denied` when the person may no longer read the source. The answer is the same whether or not the event can be written. */
export async function recordLostSource(request: Pick<ExtensionRequest, 'audit' | 'principalId' | 'principalRole' | 'traceId' | 'sourceReadable'>, sourceId: string, event: Pick<AuditEvent, 'action' | 'investigationId' | 'resourceType' | 'resourceRef'>): Promise<void> {
  // a check that cannot answer is not a denial
  if ((await request.sourceReadable?.(sourceId).catch(() => undefined)) !== false) return;
  const denied: AuditEvent = { actorId: request.principalId, actorRole: request.principalRole, result: 'denied', sourceId, traceId: request.traceId, ...event };
  await request.audit.record(denied).catch(() => request.audit.failed?.(denied));
}
